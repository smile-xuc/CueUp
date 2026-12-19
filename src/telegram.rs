//! A trusted local bridge may report one Telegram task at a time. Never consume
//! Bot API updates here: only numeric routing metadata and a closed state enum.
use crate::{
    config, journal,
    model::{self, Run, Snapshot},
    sessions, spaces,
};
use anyhow::{Result, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs::{self, File, OpenOptions},
    io::{ErrorKind, IsTerminal, Read, Write},
    os::{
        fd::AsRawFd,
        unix::fs::{MetadataExt, OpenOptionsExt},
    },
    path::Path,
};
use uuid::Uuid;

const DAY: i64 = 86_400_000;
const MAX_ROWS: usize = 4096;
const MAX_BYTES: u64 = 2 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Event {
    bot_id: i64,
    chat_id: i64,
    message_id: i64,
    sent_at: i64,
    state: State,
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum State {
    Received,
    Running,
    Unknown,
    Reply,
}
impl State {
    fn advances(self, next: State) -> bool {
        matches!(
            (self, next),
            (Self::Received, Self::Running | Self::Unknown | Self::Reply)
                | (Self::Running, Self::Unknown | Self::Reply)
                | (Self::Unknown, Self::Reply)
        )
    }
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Receipt {
    id: String,
    device: String,
    project: Option<String>,
    sent: i64,
    updated: i64,
    state: State,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Ledger {
    namespace: String,
    rows: Vec<Receipt>,
}

fn allowed_project(s: &str) -> bool {
    journal::allowed(s) && model::safe_title(s)
}
fn private(file: &File) -> Result<()> {
    let meta = file.metadata()?;
    // SAFETY: getuid has no preconditions.
    ensure!(
        meta.is_file()
            && meta.uid() == unsafe { libc::getuid() }
            && meta.nlink() == 1
            && meta.mode() & 0o077 == 0
            && meta.len() <= MAX_BYTES
    );
    Ok(())
}
fn open() -> OpenOptions {
    let mut options = OpenOptions::new();
    options
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .mode(0o600);
    options
}
fn read(dir: &Path) -> Result<Option<Ledger>> {
    let file = match open().read(true).open(dir.join("receipts.json")) {
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        other => other?,
    };
    private(&file)?;
    let ledger: Ledger = serde_json::from_reader(file.take(MAX_BYTES))?;
    ensure!(sessions::identifier(&ledger.namespace) && ledger.rows.len() <= MAX_ROWS);
    let mut seen = HashSet::new();
    for row in &ledger.rows {
        ensure!(
            sessions::identifier(&row.id)
                && seen.insert(&row.id)
                && model::id(&row.device)
                && row.project.as_deref().is_none_or(allowed_project)
                && row.sent > 0
                && row.sent <= row.updated
        );
    }
    Ok(Some(ledger))
}

fn write(dir: &Path, ledger: &Ledger) -> Result<()> {
    let bytes = serde_json::to_vec(ledger)?;
    ensure!(bytes.len() as u64 <= MAX_BYTES);
    let tmp = dir.join(format!("{}.tmp", Uuid::new_v4().simple()));
    let mut out = open().write(true).create_new(true).open(&tmp)?;
    out.write_all(&bytes)?;
    out.sync_all()?;
    fs::rename(tmp, dir.join("receipts.json"))?;
    Ok(())
}

fn ingest(
    dir: &Path,
    device: &str,
    project: Option<&str>,
    bytes: &[u8],
    now: i64,
) -> Result<Value> {
    let event: Event = serde_json::from_slice(bytes)?;
    ensure!(event.bot_id > 0 && event.chat_id != 0 && event.message_id > 0);
    ensure!(model::id(device) && project.is_none_or(allowed_project));
    let sent = event
        .sent_at
        .checked_mul(1000)
        .ok_or_else(|| anyhow::anyhow!("time"))?;
    ensure!((now - DAY..=now).contains(&sent));

    // Lock a stable inode across read/modify/rename. Readers see either complete version.
    let lock = open()
        .write(true)
        .create(true)
        .truncate(false)
        .open(dir.join("write.lock"))?;
    private(&lock)?;
    // SAFETY: lock is held open until this function returns.
    ensure!(unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX) } == 0);
    let mut ledger = read(dir)?.unwrap_or_else(|| Ledger {
        namespace: Uuid::new_v4().simple().to_string(),
        rows: vec![],
    });
    ledger.rows.retain(|row| row.sent >= now - DAY);
    // The per-installation namespace is a public salt, not a credential.
    let digest = Sha256::new()
        .chain_update(b"cueup/telegram/v1")
        .chain_update(ledger.namespace.as_bytes())
        .chain_update(event.bot_id.to_be_bytes())
        .chain_update(event.chat_id.to_be_bytes())
        .chain_update(event.message_id.to_be_bytes())
        .finalize();
    let id = Uuid::from_slice(&digest[..16])?.simple().to_string();
    let change = if let Some(row) = ledger.rows.iter_mut().find(|r| r.id == id) {
        // A replay cannot retarget an existing receipt, reset its age or change its project.
        ensure!(
            row.device == device
                && row.sent == sent
                && project.is_none_or(|p| row.project.as_deref() == Some(p))
        );
        if !row.state.advances(event.state) {
            return Ok(json!({"id":format!("tg-{id}"),"change":"ignored","state":row.state}));
        }
        row.state = event.state;
        row.updated = row.updated.max(now);
        "updated"
    } else {
        ensure!(ledger.rows.len() < MAX_ROWS);
        ledger.rows.push(Receipt {
            id: id.clone(),
            device: device.into(),
            project: project.map(str::to_owned),
            sent,
            updated: now,
            state: event.state,
        });
        "created"
    };
    write(dir, &ledger)?;
    Ok(json!({"id":format!("tg-{id}"),"change":change,"state":event.state}))
}

pub fn execute(args: &[&str]) -> Result<Value> {
    let (device, project) = match args {
        [device] => (*device, None),
        [device, "--project", project] if allowed_project(project) => (*device, Some(*project)),
        _ => bail!("arguments"),
    };
    ensure!(
        config::load()?
            .iter()
            .any(|d| d.id == device && d.agent() && d.observe == Some(true))
    );
    ensure!(!std::io::stdin().is_terminal());
    let bytes = crate::input(512)?;
    ingest(
        &spaces::root("telegram", true)?,
        device,
        project,
        &bytes,
        model::now(),
    )
}

pub fn annotate(db: &mut Snapshot, now: i64) -> Result<()> {
    if !db.devices.iter().any(|d| d.activity.is_some()) {
        return Ok(());
    }
    if !config::directory()?.join("telegram").try_exists()? {
        return Ok(());
    }
    if let Some(ledger) = read(&spaces::root("telegram", false)?)? {
        merge(db, ledger, now);
    }
    Ok(())
}

fn merge(db: &mut Snapshot, mut ledger: Ledger, now: i64) {
    let ids: HashSet<_> = db
        .devices
        .iter()
        .filter(|d| d.activity.is_some() && matches!(d.runtime.as_str(), "Hermes" | "OpenClaw"))
        .map(|d| &d.id)
        .collect();
    ledger.rows.sort_by_key(|r| std::cmp::Reverse(r.updated));
    let limit = 50.min(500usize.saturating_sub(db.runs.len()));
    for row in ledger
        .rows
        .into_iter()
        .filter(|r| r.sent >= now - DAY && r.updated <= now && ids.contains(&r.device))
        .take(limit)
    {
        let (state, evidence) = match row.state {
            State::Received => ("waiting", "已登记 Telegram 任务，尚无执行证据。"),
            State::Running if now - row.updated <= model::TTL => {
                ("running", "原入口报告正在执行。")
            }
            State::Running | State::Unknown => {
                ("unknown", "尚未确认结果，请在原 Telegram 对话中核对。")
            }
            State::Reply => ("review", "原入口已报告回复，请在 Telegram 中核对交付。"),
        };
        let at = chrono::DateTime::from_timestamp_millis(row.sent)
            .unwrap()
            .with_timezone(&chrono::Local)
            .format("%H:%M:%S");
        db.runs.push(Run {
            id: format!("tg-{}", row.id),
            device: row.device,
            source: "telegram".into(),
            title: format!("Telegram · {at} · {}", &row.id[..6]),
            project: row.project.as_deref().map(model::brand),
            state: state.into(),
            evidence: Some(evidence.into()),
            started_at: Some(model::iso(row.sent)),
            recorded_at: Some(model::iso(row.updated)),
            metrics: None,
            context: None,
            bot: None,
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const NOW: i64 = 1_890_000_000_000;
    fn sample() -> Value {
        json!({"botId":12345678911_i64,"chatId":-99988877766_i64,"messageId":77766655544_i64,"sentAt":NOW/1000,"state":"received"})
    }
    fn desk() -> Snapshot {
        let mut db: Snapshot = serde_json::from_str(include_str!("../examples/demo.json")).unwrap();
        db.runs.clear();
        db
    }
    fn exercise(test: impl FnOnce(&Path)) {
        let dir =
            spaces::private(std::env::temp_dir().join(Uuid::new_v4().to_string()), true).unwrap();
        test(&dir);
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn repeated_delivery_survives_restart_without_storing_identifiers() {
        exercise(|dir| {
            let bytes = sample().to_string();
            let first = ingest(dir, "mini", Some("Reports"), bytes.as_bytes(), NOW).unwrap();
            assert_eq!(first["change"], "created");
            for i in 1..=2 {
                let other = ingest(dir, "mini", None, bytes.as_bytes(), NOW + i).unwrap();
                assert_eq!(other["id"], first["id"]);
                assert_eq!(other["change"], "ignored");
            }
            let ledger = read(dir).unwrap().unwrap();
            assert_eq!(ledger.rows.len(), 1);
            assert_eq!(ledger.rows[0].updated, NOW);
            let mut db = desk();
            merge(&mut db, ledger, NOW + 3);
            db.validate().unwrap();
            assert_eq!(db.runs.len(), 1);
            assert_eq!(db.runs[0].project.as_deref(), Some("Reports"));
            assert_eq!(db.runs[0].state, "waiting");
            assert_eq!(db.runs[0].source, "telegram");
            let stored = fs::read_to_string(dir.join("receipts.json")).unwrap();
            for private in [
                "12345678911",
                "-99988877766",
                "77766655544",
                "botId",
                "messageId",
                "chatId",
            ] {
                assert!(!stored.contains(private));
                assert!(!serde_json::to_string(&db.runs).unwrap().contains(private));
                assert!(!first.to_string().contains(private));
            }
        })
    }
    #[test]
    fn different_bots_chats_and_messages_are_distinct_even_in_one_second() {
        exercise(|dir| {
            let mut ids = HashSet::new();
            for field in [None, Some("botId"), Some("chatId"), Some("messageId")] {
                let mut event = sample();
                if let Some(field) = field {
                    event[field] = json!(15)
                }
                let receipt = ingest(dir, "mini", None, event.to_string().as_bytes(), NOW).unwrap();
                assert!(ids.insert(receipt["id"].to_string()));
            }
            let mut db = desk();
            db.devices.iter_mut().for_each(|d| d.activity = None);
            merge(&mut db, read(dir).unwrap().unwrap(), NOW);
            assert!(db.runs.is_empty());
        })
    }
    #[test]
    fn replays_cannot_move_reopen_or_auto_accept_an_observed_task() {
        exercise(|dir| {
            let event = sample();
            let send = |device: &str, project: Option<&str>, state: &str, clock: i64| {
                let mut next = event.clone();
                next["state"] = json!(state);
                ingest(dir, device, project, next.to_string().as_bytes(), clock)
            };
            let rows = |clock| {
                let mut db = desk();
                merge(&mut db, read(dir).unwrap().unwrap(), clock);
                db.runs
            };
            send("mini", Some("Alpha"), "running", NOW).unwrap();
            assert_eq!(rows(NOW)[0].state, "running");
            assert_eq!(rows(NOW + model::TTL + 1)[0].state, "unknown");
            assert!(send("win", None, "reply", NOW + 1).is_err());
            assert!(send("mini", Some("Beta"), "reply", NOW + 2).is_err());
            assert!(send("mini", None, "accepted", NOW + 3).is_err());
            assert_eq!(
                send("mini", None, "reply", NOW + 4).unwrap()["change"],
                "updated"
            );
            for state in ["received", "running", "unknown", "reply"] {
                assert_eq!(
                    send("mini", None, state, NOW + 5).unwrap()["change"],
                    "ignored"
                );
            }
            let result = rows(NOW + 6);
            assert_eq!(result.len(), 1);
            assert_eq!(result[0].state, "review");
            assert_eq!(result[0].recorded_at, Some(model::iso(NOW + 4)));
            assert!(rows(NOW + DAY + 1).is_empty());
            assert!(send("mini", None, "reply", NOW + DAY + 1).is_err());
        })
    }
    #[test]
    fn reject_body_and_unusable_identity_before_recording() {
        exercise(|dir| {
            for (name, value) in [
                ("text", json!("example")),
                ("chatId", json!(0)),
                ("messageId", json!(null)),
                ("botId", json!("123")),
                ("sentAt", json!(NOW)),
                ("sentAt", json!(i64::MAX)),
            ] {
                let mut event = sample();
                event[name] = value;
                assert!(ingest(dir, "mini", None, event.to_string().as_bytes(), NOW).is_err());
            }
            assert!(read(dir).unwrap().is_none());
        })
    }
    #[test]
    fn concurrent_replays_create_a_single_receipt() {
        exercise(|dir| {
            std::thread::scope(|s| {
                let views: Vec<_> = (0..8)
                    .map(|_| {
                        s.spawn(|| {
                            ingest(dir, "mini", None, sample().to_string().as_bytes(), NOW).unwrap()
                        })
                    })
                    .collect();
                assert_eq!(
                    views
                        .into_iter()
                        .map(|h| h.join().unwrap())
                        .filter(|r| r["change"] == "created")
                        .count(),
                    1
                );
            });
            assert_eq!(read(dir).unwrap().unwrap().rows.len(), 1);
        })
    }
}
