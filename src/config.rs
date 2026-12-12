use crate::model::{Device, id, safe_title, text};
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashSet},
    env, fs,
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
}
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Target {
    pub id: String,
    pub name: String,
    pub profile: Profile,
    #[serde(default, deserialize_with = "crate::model::present")]
    pub alias: Option<String>,
    #[serde(default, deserialize_with = "crate::model::present")]
    pub observe: Option<bool>,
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
        };
        Device {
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
        let simple = |c: u8| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-');
        match &row.alias {
            None => ensure!(row.profile == Profile::Local),
            Some(s) => ensure!(
                row.profile != Profile::Local
                    && (1..=63).contains(&s.len())
                    && s.as_bytes()[0].is_ascii_alphanumeric()
                    && s.bytes().all(simple)
            ),
        }
        ensure!(row.agent() || (row.dispatch.is_none() && row.observe.is_none()));
        ensure!(row.profile != Profile::Linux || row.schedules.is_none());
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
    match fs::read(directory()?.join("devices.json")) {
        Ok(b) => parse(&b),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            parse(r#"[{"id":"local","name":"这台电脑","profile":"local"}]"#.as_bytes())
        }
        Err(e) => Err(e.into()),
    }
}
