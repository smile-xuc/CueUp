//! Balance compares single-volume budgets. It never creates a job or a destination.
use crate::{
    equipment::{Equipment, Volume, VolumeKind},
    model::{Role, now},
    process,
    refresh::{Diagnostic, Live},
    routing::Candidate,
};
use serde_json::{Value, json};
use std::{collections::BTreeMap, path::Path};
use tokio::process::Command;

fn budget(v: &Volume, role: Role, ready: bool) -> Value {
    // All sizes in MiB. Never pool shares or assume that two volumes are separate disks.
    let reserve = v.total.div_ceil(10).max(10 * 1024).min(v.total);
    let room = v.free.saturating_sub(reserve);
    let purpose = match (role, v.kind) {
        _ if v.readonly == Some(true) => "readonly",
        _ if room == 0 => "pressure",
        (Role::Coordinator, VolumeKind::External) => "cache",
        (Role::Coordinator, VolumeKind::Network) => "archive",
        (Role::Coordinator, VolumeKind::Home) => "protect",
        (Role::Worker, VolumeKind::Data | VolumeKind::External) if ready => "stage",
        (Role::Worker, VolumeKind::Home) if ready => "workspace",
        _ => "observe",
    };
    json!({"volume":v,"purpose":purpose,"reserve":reserve,"room":room})
}

fn status(info: &Diagnostic, role: Role, link: &str, time: i64) -> &'static str {
    if role == Role::Service {
        "service"
    } else if !info.pending.is_empty() {
        "pending"
    } else if !matches!(link, "local" | "reachable") || info.error == Some("identity") {
        "offline"
    } else if info.equipment_failed || info.equipment.is_none() {
        "unknown"
    } else if !info.equipment.as_ref().is_some_and(|e| e.fresh(time)) {
        "stale"
    } else {
        "current"
    }
}

// Storage fit is only a preflight. No compute, data access or write permission is implied.
fn batch_window(e: &Equipment, load: Option<&Candidate>, eligible: bool) -> Option<&'static str> {
    let load = load?;
    if !eligible || e.ac != Some(true) || e.available? < 4096 || e.cpu? >= 80 {
        return None;
    }
    if load.running > 0 || load.waiting > 0 || load.due_soon > 0 {
        Some("later")
    } else if load.partial {
        Some("verify")
    } else {
        Some("preview")
    }
}

pub fn plan(
    live: &Live,
    choices: &BTreeMap<&str, Vec<Value>>,
    loads: &[Candidate],
    time: i64,
) -> Value {
    let mut devices = vec![];
    for (d, info) in live.snapshot.devices.iter().zip(&live.checks) {
        let role = d.node.as_ref().map_or(Role::Observer, |n| n.role);
        let state = status(info, role, &d.link, time);
        let Some(e) = info
            .equipment
            .as_ref()
            .filter(|_| state == "current" && d.id == info.id)
        else {
            devices.push(json!({"device":d.id,"role":role,"state":state,"disks":[],"tasks":[]}));
            continue;
        };
        let mut tasks = vec![];
        if role == Role::Worker {
            for kind in ["agent", "review", "research", "build", "browser", "linux"] {
                if let Some(rank) = choices.get(kind).and_then(|rows| {
                    rows.iter()
                        .filter(|x| x["decision"] == "suggest")
                        .position(|x| x["device"] == d.id)
                }) {
                    tasks.push(json!({"kind":kind,"rank":rank+1}));
                }
            }
        }
        let load = loads.iter().find(|l| l.id == d.id);
        let window = batch_window(e, load, !tasks.is_empty());
        let disks: Vec<_> = e
            .volumes
            .iter()
            .map(|v| budget(v, role, window.is_some()))
            .collect();
        devices.push(
            json!({"device":d.id,"role":role,"state":state,"at":e.at,"os":e.os,
            "cpu":e.cpu,"available":e.available,"ac":e.ac,"disks":disks,"tasks":tasks,
            "batchWindow":window,"dueSoon":load.map(|l|l.due_soon),
            "running":load.map(|l|l.running),"waiting":load.map(|l|l.waiting),
            "agentReason":choices.get("agent").and_then(|rows|rows.iter().find(|x|x["device"]==d.id)).map(|x|&x["reason"])}),
        );
    }
    json!({"preview":true,"unit":"MiB","devices":devices})
}

// On demand only. Never accept a path from an API client, follow symlinks, or walk user documents.
async fn measured(home: &Path, relative: &str) -> Option<u64> {
    use std::os::unix::fs::MetadataExt;
    let dir = home.join(relative);
    if !home.is_absolute()
        || dir.canonicalize().ok()? != dir
        || !dir.is_dir()
        || dir.metadata().ok()?.dev() != home.metadata().ok()?.dev()
    {
        return None;
    }
    let mut cmd = Command::new("/usr/bin/du");
    cmd.args(["-skx"]).arg(&dir);
    let out = process::run(cmd, &[], 4, 4096).await.ok()?;
    let kib = std::str::from_utf8(&out)
        .ok()?
        .split_whitespace()
        .next()?
        .parse::<u64>()
        .ok()?;
    Some(kib.div_ceil(1024))
}

pub async fn caches() -> Value {
    let mut rows = vec![];
    if let Some(home) = std::env::var_os("HOME") {
        let home = Path::new(&home);
        let (runtime, app, gradle, xcode) = tokio::join!(
            measured(home, ".cache/codex-runtimes"),
            measured(home, "Library/Caches/Codex"),
            measured(home, ".gradle/caches"),
            measured(home, "Library/Developer/Xcode/DerivedData")
        );
        for (id, size) in [
            ("runtime", runtime),
            ("app", app),
            ("gradle", gradle),
            ("xcode", xcode),
        ] {
            if let Some(size) = size {
                rows.push(json!({"kind":id,"size":size}));
            }
        }
    }
    json!({"preview":true,"at":now(),"unit":"MiB","caches":rows})
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn staging_requires_a_worker_with_headroom_and_checks_the_queue() {
        let mut load = Candidate {
            id: "worker".into(),
            runtime: "Hermes".into(),
            compute: Default::default(),
            running: 0,
            waiting: 0,
            due_soon: 0,
            partial: false,
        };
        let mut e = Equipment {
            available: Some(5000),
            ac: Some(true),
            cpu: Some(12),
            ..Default::default()
        };
        assert_eq!(batch_window(&e, Some(&load), true), Some("preview"));
        assert_eq!(batch_window(&e, Some(&load), false), None);
        load.due_soon = 1;
        assert_eq!(batch_window(&e, Some(&load), true), Some("later"));
        e.ac = Some(false);
        assert_eq!(batch_window(&e, Some(&load), true), None);
        e.ac = Some(true);
        e.available = Some(2048);
        assert_eq!(batch_window(&e, Some(&load), true), None);
    }

    #[tokio::test]
    async fn cache_measurement_skips_linked_directories() {
        use std::os::unix::fs::symlink;
        let root = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir_all(root.join("ordinary")).unwrap();
        symlink(root.join("ordinary"), root.join("alias")).unwrap();
        assert!(measured(&root, "ordinary").await.is_some());
        assert!(measured(&root, "alias").await.is_none());
        assert!(measured(&root, "missing").await.is_none());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn capacity_is_not_authority() {
        let mut v = Volume {
            kind: VolumeKind::Data,
            total: 204800,
            free: 30720,
            readonly: None,
            encrypted: None,
        };
        assert_eq!(budget(&v, Role::Worker, true)["room"], 10240);
        assert_eq!(budget(&v, Role::Worker, false)["purpose"], "observe");
        assert_eq!(budget(&v, Role::Observer, true)["purpose"], "observe");
        assert_eq!(budget(&v, Role::Worker, true)["purpose"], "stage");
        v.kind = VolumeKind::Network;
        assert_eq!(budget(&v, Role::Coordinator, false)["purpose"], "archive");
        v.readonly = Some(true);
        assert_eq!(budget(&v, Role::Coordinator, true)["purpose"], "readonly");
        v.readonly = None;
        v.kind = VolumeKind::External;
        v.free = 2;
        assert_eq!(budget(&v, Role::Coordinator, false)["room"], 0);
        assert_eq!(budget(&v, Role::Coordinator, false)["purpose"], "pressure");
        v.total = 102400;
        v.free = 102400;
        assert_eq!(budget(&v, Role::Coordinator, false)["purpose"], "cache");
    }

    #[test]
    fn failed_or_old_samples_do_not_carry_over() {
        let mut d = Diagnostic {
            equipment: Some(Equipment {
                at: 1,
                ..Default::default()
            }),
            ..Default::default()
        };
        let state = |d: &Diagnostic, t| status(d, Role::Worker, "reachable", t);
        assert_eq!(state(&d, 60001), "current");
        assert_eq!(state(&d, 60002), "stale");
        assert_eq!(state(&d, 0), "stale");
        d.equipment_failed = true;
        assert_eq!(state(&d, 2), "unknown");
        d.pending.push(crate::collect::Part::Check);
        assert_eq!(state(&d, 2), "pending");
        assert_eq!(status(&d, Role::Service, "reachable", 2), "service");
    }
}
