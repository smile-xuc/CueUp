use crate::{
    config::{Profile, Target},
    model::{self, now},
    process,
};
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use tokio::process::Command;

#[derive(Serialize, Deserialize, Debug, Clone, Copy, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum VolumeKind {
    Home,
    External,
    Data,
    Network,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct Volume {
    pub kind: VolumeKind,
    pub total: u64,
    pub free: u64,
    pub readonly: Option<bool>,
    pub encrypted: Option<bool>,
}

#[derive(Serialize, Deserialize, Debug, Clone, Default)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Equipment {
    pub os: String,
    pub arch: String,
    pub chip: Option<String>,
    pub gpu: Option<String>,
    pub cores: Option<u32>,
    pub threads: Option<u32>,
    pub memory: Option<u64>,
    pub available: Option<u64>,
    pub disk: Option<u64>,
    #[serde(default)]
    pub volumes: Vec<Volume>,
    pub cpu: Option<u8>,
    pub ac: Option<bool>,
    pub idle: Option<bool>,
    pub tools: Vec<String>,
    #[serde(default)]
    pub at: i64,
}
impl Equipment {
    fn parse(data: &[u8]) -> Result<Self> {
        let mut r: Self = serde_json::from_slice(data)?;
        ensure!(
            r.volumes.len() <= 12
                && r.volumes
                    .iter()
                    .filter(|v| v.kind == VolumeKind::Home)
                    .count()
                    <= 1
                && r.volumes
                    .iter()
                    .all(|v| v.total > 0 && v.free <= v.total && v.total < (1 << 42))
        );
        ensure!(
            matches!(r.os.as_str(), "Windows" | "Linux" | "macOS")
                && matches!(
                    r.arch.as_str(),
                    "arm64" | "x86_64" | "i386" | "x86" | "armv7l" | "riscv64"
                )
        );
        ensure!(
            r.cpu.is_none_or(|v| v <= 100)
                && r.memory.is_none_or(|n| n > 0 && n < 1 << 30)
                && r.available.zip(r.memory).is_none_or(|(a, b)| a <= b)
        );
        for t in [&mut r.chip, &mut r.gpu] {
            if t.as_deref()
                .is_some_and(|x| !model::safe_title(x) || x.len() > 80 || !x.is_ascii())
            {
                *t = None
            }
        }
        ensure!(
            r.tools.len() <= 24
                && r.tools.iter().all(|s| matches!(
                    s.as_str(),
                    "node"
                        | "git"
                        | "cargo"
                        | "rustc"
                        | "docker"
                        | "podman"
                        | "ollama"
                        | "python3"
                        | "clang"
                        | "chromium"
                        | "firefox"
                        | "edge"
                        | "chrome"
                        | "xcode"
                        | "safari"
                        | "clt"
                        | "hyprland"
                ))
        );
        r.at = now();
        Ok(r)
    }
    pub fn has(&self, k: &str) -> bool {
        self.tools.iter().any(|t| t == k)
    }
    pub fn fresh(&self, time: i64) -> bool {
        (0..=60_000).contains(&time.saturating_sub(self.at))
    }
}
const SAMPLE: &[u8] = include_bytes!("probes/equipment.py");
pub async fn probe(row: &Target) -> Result<Equipment> {
    let bytes = match row.profile {
        Profile::Local => {
            let mut cmd = Command::new("/usr/bin/python3");
            cmd.args(["-I", "-B", "-"]);
            process::run(cmd, SAMPLE, 6, 4096).await?
        }
        Profile::HomeAssistant => anyhow::bail!("service"),
        Profile::OpenClaw => process::ssh(row, "python -I -B -", SAMPLE, 12, 4096).await?,
        _ => process::ssh(row, "python3 -I -B -", SAMPLE, 9, 4096).await?,
    };
    Equipment::parse(&bytes)
}
pub async fn identity(row: &Target) -> Result<String> {
    let cmd = if row.profile == Profile::OpenClaw {
        "python -I -B - identity"
    } else {
        "python3 -I -B - identity"
    };
    let bytes = process::ssh(row, cmd, SAMPLE, 10, 128).await?;
    let s = std::str::from_utf8(&bytes)?.trim();
    ensure!(s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()));
    Ok(s.into())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn storage_samples_are_bounded_and_anonymous() {
        let mut data = serde_json::to_value(Equipment {
            os: "Linux".into(),
            arch: "arm64".into(),
            ..Default::default()
        })
        .unwrap();
        let ok = |v: &serde_json::Value| Equipment::parse(&serde_json::to_vec(v).unwrap()).is_ok();
        let volume = serde_json::json!({"kind":"network","free":0,"total":8192});
        data["volumes"] = serde_json::json!([volume]);
        assert!(ok(&data));
        data["volumes"][0]["free"] = 9000.into();
        assert!(!ok(&data));
        data["volumes"][0] = volume.clone();
        data["volumes"][0]["path"] = "unexpected".into();
        assert!(!ok(&data));
        data["volumes"] = serde_json::json!(vec![volume; 13]);
        assert!(!ok(&data));
    }
    #[test]
    fn only_typed_facts_and_fresh_readings() {
        let mut eq = Equipment {
            os: "Linux".into(),
            arch: "arm64".into(),
            tools: vec!["node".into()],
            chip: Some("private@example.invalid".into()),
            ..Default::default()
        };
        let sample = Equipment::parse(&serde_json::to_vec(&eq).unwrap()).unwrap();
        assert!(
            sample.chip.is_none()
                && sample.fresh(sample.at + 60_000)
                && !sample.fresh(sample.at + 60_001)
        );
        eq.tools.push("unexpected".into());
        assert!(Equipment::parse(&serde_json::to_vec(&eq).unwrap()).is_err());
    }
}
