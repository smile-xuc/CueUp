use crate::{
    config::directory,
    model::{Run, Snapshot, TTL, brand, now},
};
use anyhow::{Result, ensure};
use chrono::{DateTime, Local};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs::{DirBuilder, File, OpenOptions},
    io::{ErrorKind, Write},
    os::unix::fs::{DirBuilderExt, FileExt, MetadataExt, OpenOptionsExt},
    sync::LazyLock,
};
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    #[serde(skip_serializing_if = "Option::is_none")]
    bot: Option<String>,
    id: String,
    device: String,
    at: i64,
    phase: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    project: Option<String>,
}
pub fn allowed(s: &str) -> bool {
    static NAME: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^[\p{L}\p{N}][\p{L}\p{N} _.-]*$").unwrap());
    static KEY: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)^(sk-|gh[pousr]_|github_pat_)").unwrap());
    s.encode_utf16().count() <= 24 && s.trim() == s && NAME.is_match(s) && !KEY.is_match(s)
}
fn open(append: bool) -> Result<Option<File>> {
    let base = directory()?;
    if append {
        DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&base)?;
    }
    let file = OpenOptions::new()
        .read(!append)
        .create(append)
        .append(append)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(base.join("dispatch.jsonl"));
    let file = match file {
        Err(e) if !append && e.kind() == ErrorKind::NotFound => return Ok(None),
        other => other?,
    };
    let meta = file.metadata()?;
    // SAFETY: getuid has no preconditions or pointers.
    let uid = unsafe { libc::getuid() };
    ensure!(meta.is_file() && meta.nlink() == 1 && meta.uid() == uid && meta.mode() & 0o077 == 0);
    Ok(Some(file))
}
pub fn record(
    id: &str,
    device: &str,
    phase: &str,
    project: Option<&str>,
    bot: Option<&str>,
) -> Result<()> {
    ensure!(bot.is_none_or(crate::model::bot_id));
    ensure!(project.is_none_or(allowed));
    let entry = Entry {
        bot: bot.map(Into::into),
        id: id.into(),
        device: device.into(),
        at: now(),
        phase: phase.into(),
        project: project.map(Into::into),
    };
    let mut bytes = serde_json::to_vec(&entry)?;
    bytes.push(b'\n');
    open(true)?.unwrap().write_all(&bytes)?;
    Ok(())
}

pub fn decorate(mut db: Snapshot) -> Result<Snapshot> {
    let time = now();
    if let Some(file) = open(false)? {
        let len = file.metadata()?.len();
        let mut bytes = vec![0; len.min(65536) as usize];
        file.read_exact_at(&mut bytes, len.saturating_sub(65536))?;
        merge(&mut db, &bytes, time);
        crate::sessions::annotate(&mut db);
    }
    crate::telegram::annotate(&mut db, time)?;
    db.validate()?;
    Ok(db)
}

fn merge(db: &mut Snapshot, bytes: &[u8], time: i64) {
    let mut runs: HashMap<String, (i64, bool, Run)> = HashMap::new();
    for line in bytes.split(|&b| b == b'\n') {
        let Ok(Entry {
            bot,
            id,
            device,
            phase,
            at,
            project,
        }) = serde_json::from_slice(line)
        else {
            continue;
        };
        let Some(d) = db.devices.iter().find(|d| d.id == device) else {
            continue;
        };
        if bot
            .as_deref()
            .is_some_and(|s| !crate::model::bot_id(s) || phase != "start")
            || at < time - 86_400_000
            || at > time
            || id.len() != 32
            || !id
                .bytes()
                .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
        {
            continue;
        }
        let prior = runs.get(&id);
        let (state, mut evidence) = match (phase.as_str(), prior) {
            ("start", None) if project.as_deref().is_none_or(allowed) => {
                if time - at < TTL {
                    ("waiting", "等待回复，尚未确认执行状态。".to_owned())
                } else {
                    (
                        "unknown",
                        "结果未明，请先在原机核对，避免重复派发。".to_owned(),
                    )
                }
            }
            ("reply" | "unknown", Some((start, false, old)))
                if *start <= at && device == old.device && project.is_none() =>
            {
                if phase == "reply" {
                    ("review", "收到助手回复，结果请在派单端核对。".to_owned())
                } else {
                    (
                        "unknown",
                        "结果未明，请先在原机核对，避免重复派发。".to_owned(),
                    )
                }
            }
            _ => continue,
        };
        if let Some((start, _, _)) = prior {
            evidence.push_str(&format!(" · {} 秒", (at - start + 500) / 1000));
        }
        let label = prior
            .and_then(|(_, _, old)| old.project.clone())
            .or_else(|| project.as_deref().map(brand));
        let clock = DateTime::from_timestamp_millis(at)
            .unwrap()
            .with_timezone(&Local)
            .format("%H:%M:%S");
        let row = Run {
            context: None,
            bot: prior.and_then(|(_, _, old)| old.bot.clone()).or(bot),
            started_at: Some(crate::model::iso(prior.map_or(at, |(time, _, _)| *time))),
            recorded_at: Some(crate::model::iso(at)),
            id: format!("cli-{id}"),
            title: format!("{} · {clock} · {}", d.runtime, &id[..6]),
            device,
            source: "desk".into(),
            state: state.into(),
            project: label,
            evidence: Some(evidence),
            metrics: None,
        };
        runs.insert(id, (at, phase != "start", row));
    }
    let mut list = runs.into_values().collect::<Vec<_>>();
    list.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.2.id.cmp(&b.2.id)));
    db.runs.extend(list.into_iter().take(50).map(|(_, _, r)| r));
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn replies_are_not_acceptance() {
        let mut db: Snapshot = serde_json::from_str(include_str!("../examples/demo.json")).unwrap();
        let mut lines = String::new();
        for (device, phase, project) in [
            ("mini", "start", Some("CrewUp Test")),
            ("air", "reply", None),
            ("mini", "reply", None),
            ("mini", "unknown", None),
        ] {
            let e = Entry {
                bot: (phase == "start").then(|| "research".into()),
                id: "a".repeat(32),
                device: device.into(),
                at: 1000,
                phase: phase.into(),
                project: project.map(Into::into),
            };
            lines += &format!("{}\n", serde_json::to_string(&e).unwrap());
        }
        let n = db.runs.len();
        merge(&mut db, lines.as_bytes(), 2000);
        assert_eq!(db.runs.len(), n + 1);
        assert_eq!(db.runs[n].state, "review");
        assert_eq!(db.runs[n].bot.as_deref(), Some("research"));
        assert_eq!(db.runs[n].project.as_deref(), Some("CueUp Test"));
        db.validate().unwrap();
    }
}
