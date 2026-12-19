use crate::model::{Compute, Device, Node, Role, id, safe_title, text};
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashSet},
    env, fs,
    net::Ipv4Addr,
    path::PathBuf,
};

pub fn directory() -> Result<PathBuf> {
    let base = PathBuf::from(env::var_os("HOME").ok_or_else(|| anyhow::anyhow!("HOME"))?)
        .join(".local/share");
    ensure!(base.is_absolute());
    let (current, old) = (base.join("CueUp"), base.join("CrewUP"));
    Ok(
        if current.symlink_metadata().is_err() && old.symlink_metadata().is_ok() {
            old
        } else {
            current
        },
    )
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Profile {
    Local,
    Hermes,
    OpenClaw,
    Linux,
    HomeAssistant,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Plugin {
    DailySummary,
}
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Target {
    #[serde(skip)]
    pub linked: Option<String>,
    #[serde(default)]
    pub bots: Vec<crate::model::Bot>,
    pub id: String,
    pub name: String,
    pub profile: Profile,
    #[serde(default, deserialize_with = "crate::model::present")]
    pub compute: Option<Compute>,
    #[serde(default)]
    pub plugins: Vec<Plugin>,
    #[serde(default, deserialize_with = "crate::model::present")]
    pub alias: Option<String>,
    #[serde(default, deserialize_with = "crate::model::present")]
    pub address: Option<Ipv4Addr>,
    #[serde(default, deserialize_with = "crate::model::present")]
    pub observe: Option<bool>,
    #[serde(default, deserialize_with = "crate::model::present")]
    pub capabilities: Option<bool>,
    #[serde(default)]
    pub lan_inference: bool,
    #[serde(default, deserialize_with = "crate::model::present")]
    pub dispatch: Option<bool>,
    #[serde(default, deserialize_with = "crate::model::present")]
    pub schedules: Option<bool>,
    #[serde(default, deserialize_with = "crate::model::present")]
    pub launch_agents: Option<BTreeMap<String, String>>,
}
impl Target {
    pub fn agent(&self) -> bool {
        matches!(self.profile, Profile::Hermes | Profile::OpenClaw)
    }
    pub fn device(&self) -> Device {
        let (os, runtime) = match self.profile {
            Profile::Local => (
                if cfg!(target_os = "macos") {
                    "macOS"
                } else {
                    "Linux"
                },
                "Codex",
            ),
            Profile::Hermes => ("macOS", "Hermes"),
            Profile::OpenClaw => ("Windows", "OpenClaw"),
            Profile::Linux => ("Linux", "Codex CLI"),
            Profile::HomeAssistant => ("未核实", "Home Assistant"),
        };
        let role = match self.profile {
            Profile::Local => Role::Coordinator,
            Profile::HomeAssistant => Role::Service,
            _ if self.agent() && self.dispatch == Some(true) => Role::Worker,
            _ => Role::Observer,
        };
        Device {
            bots: self.bots.clone(),
            node: Some(Node {
                role,
                compute: self.compute.unwrap_or_default(),
                version: None,
                version_at: None,
            }),
            id: self.id.clone(),
            name: self.name.clone(),
            os: os.into(),
            runtime: runtime.into(),
            link: "unknown".into(),
            check: "unknown".into(),
            sessions: None,
            activity: self.observe.filter(|b| *b).map(|_| None),
            schedules: vec![],
        }
    }
}
pub fn parse(bytes: &[u8]) -> Result<Vec<Target>> {
    let rows: Vec<Target> = serde_json::from_slice(bytes)?;
    ensure!((1..=12).contains(&rows.len()));
    let mut ids = HashSet::new();
    for row in &rows {
        ensure!(id(&row.id) && ids.insert(&row.id) && text(&row.name, 36));
        crate::model::validate_bots(
            &row.bots,
            !matches!(row.profile, Profile::Local | Profile::HomeAssistant),
        )?;
        let simple = |c: u8| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-');
        match row.profile {
            Profile::HomeAssistant => {
                ensure!(row.alias.is_none() && row.address.is_some_and(|ip| ip.is_private()));
            }
            Profile::Local => ensure!(row.alias.is_none() && row.address.is_none()),
            _ => {
                let s = row.alias.as_deref().unwrap_or_default();
                ensure!(
                    row.address.is_none()
                        && (1..=63).contains(&s.len())
                        && s.as_bytes()[0].is_ascii_alphanumeric()
                        && s.bytes().all(simple)
                );
            }
        }
        ensure!(
            row.plugins.is_empty() || (row.profile == Profile::Local && row.plugins.len() == 1)
        );
        ensure!(row.compute.is_none() || (row.agent() && row.dispatch == Some(true)));
        ensure!(row.profile != Profile::HomeAssistant || row.capabilities.is_none());
        ensure!(
            !row.lan_inference || (row.profile == Profile::Linux && row.capabilities == Some(true))
        );
        ensure!(row.agent() || (row.dispatch.is_none() && row.observe.is_none()));
        ensure!(row.profile == Profile::Local || row.agent() || row.schedules.is_none());
        if let Some(labels) = &row.launch_agents {
            ensure!(
                matches!(row.profile, Profile::Local | Profile::Hermes)
                    && (1..=30).contains(&labels.len())
            );
            ensure!(labels.iter().all(|(k, v)| (1..=120).contains(&k.len())
                && k.bytes().all(|c| simple(c) || c == b'.')
                && safe_title(v)));
        }
    }
    Ok(rows)
}
pub fn load() -> Result<Vec<Target>> {
    let mut rows = match fs::read(directory()?.join("devices.json")) {
        Ok(b) => parse(&b),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            parse(r#"[{"id":"local","name":"这台电脑","profile":"local"}]"#.as_bytes())
        }
        Err(e) => Err(e.into()),
    }?;
    crate::nearby::extend(&mut rows)?;
    Ok(rows)
}
