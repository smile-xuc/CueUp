//! Only the coordinator CLI can start work. A receipt is a lookup key, never
//! authorization. Only a structured version and pass/fail may accompany a batch receipt.
use crate::{
    config::{self, Profile, Target},
    dispatch, journal,
    model::Snapshot,
    process::ssh,
    spaces,
};
use anyhow::{Result, bail, ensure};
use futures_util::future::join_all;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs::OpenOptions,
    io::{IsTerminal, Read, Write},
    os::unix::{
        fs::{MetadataExt, OpenOptionsExt},
        process::CommandExt,
    },
    path::Path,
    process::Stdio,
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::UnixListener,
    time::timeout,
};
use uuid::Uuid;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Context {
    kind: String,
    batch: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    expected: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    report: Option<CheckReport>,
    #[serde(skip_serializing_if = "Option::is_none")]
    parent: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    origin: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cue: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    comparison: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    detached: Option<bool>,
}
pub fn identifier(s: &str) -> bool {
    s.len() == 32
        && s.bytes()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
}
fn uuid() -> String {
    Uuid::new_v4().simple().to_string()
}
// A deliberately small, optional report. No free text, URLs, or raw tool output.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct CheckReport {
    version: String,
    check: Check,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Check {
    Pass,
    Fail,
}
impl CheckReport {
    fn valid(&self) -> bool {
        let mut parts = self.version.split('.');
        (0..3).all(|_| {
            parts.next().is_some_and(|s| {
                (1..=5).contains(&s.len())
                    && s.bytes().all(|c| c.is_ascii_digit())
                    && (s.len() == 1 || !s.starts_with('0'))
            })
        }) && parts.next().is_none()
    }
    fn parse(text: &str) -> Option<Self> {
        if text.len() > 128 {
            return None;
        }
        serde_json::from_str::<Self>(text).ok().filter(Self::valid)
    }
}
impl Context {
    pub fn validate(&self, state: &str) -> Result<()> {
        ensure!(self.report.is_none() || state == "review");
        ensure!(identifier(&self.batch) && self.origin.as_deref().is_none_or(spaces::key));
        ensure!(
            self.expected
                .is_none_or(|n| self.kind == "run" && (2..=8).contains(&n))
        );
        ensure!(
            self.report
                .as_ref()
                .is_none_or(|r| self.expected.is_some() && r.valid())
        );
        ensure!(self.cue.as_deref().is_none_or(identifier));
        ensure!(self.comparison.as_deref().is_none_or(|s|self.kind=="run"&&matches!(s,"same"|"different"|"partial")));
        match (self.kind.as_str(), self.parent.as_deref()) {
            ("run", None) => Ok(()),
            ("branch" | "resume", Some(id)) if identifier(id) => Ok(()),
            _ => bail!("invalid lineage"),
        }
    }
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Ticket {
    context: Context,
    session: String,
    device: String,
    bot: String,
    binding: String,
    project: Option<String>,
}
fn binding(d: &Target) -> String {
    let data = serde_json::to_vec(&(&d.id, d.profile, &d.alias)).unwrap();
    base64::Engine::encode(
        &base64::engine::general_purpose::STANDARD,
        Sha256::digest(data),
    )
}
fn save(path: &Path, bytes: &[u8]) -> Result<()> {
    let mut file = OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(path)?;
    file.write_all(bytes)?;
    file.sync_data()?;
    Ok(())
}
fn read_private<T: serde::de::DeserializeOwned>(dir: &Path, id: &str) -> Result<T> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(dir.join(id))?;
    let meta = file.metadata()?;
    ensure!(
        meta.is_file()
            && meta.len() <= 4096
            && meta.nlink() == 1
            && meta.mode() & 0o077 == 0
            && meta.uid() == unsafe { libc::getuid() }
    );
    Ok(serde_json::from_reader(file.take(4097))?)
}
fn load(dir: &Path, id: &str) -> Result<Ticket> {
    ensure!(identifier(id));
    let t: Ticket = read_private(dir, id)?;
    ensure!(t.context.report.is_none());
    t.context.validate("ticket")?;
    ensure!(identifier(&t.session) && t.project.as_deref().is_none_or(journal::allowed));
    Ok(t)
}
pub fn annotate(db: &mut Snapshot) {
    let Ok(dir) = spaces::root("turns", false) else {
        return;
    };
    for r in &mut db.runs {
        if r.source == "desk"
            && let Some(id) = r.id.strip_prefix("cli-")
            && let Ok(t) = load(&dir, id)
            && r.device == t.device
            && r.bot.as_ref() == Some(&t.bot)
        {
            let mut c = t.context;
            c.report = if c.expected.is_some() && r.state == "review" {
                read_private::<CheckReport>(&dir, &format!("{id}.check"))
                    .ok()
                    .filter(CheckReport::valid)
            } else {
                None
            };
            c.comparison = ["same", "different", "partial"]
                .into_iter()
                .find(|tag| dir.join(format!("{}.{tag}", c.batch)).is_file())
                .map(str::to_owned);
            c.detached = dir
                .join(format!("{}.sock", c.batch))
                .try_exists()
                .unwrap_or(false)
                .then_some(true);
            r.context = Some(c);
        }
    }
}
struct Turn<'a> {
    target: &'a Target,
    receipt: String,
    ticket: Ticket,
}
fn prepare<'a>(
    rows: &'a [Target],
    args: &[&str],
    batch: &str,
    dir: Option<&Path>,
) -> Result<Vec<Turn<'a>>> {
    ensure!(identifier(batch));
    // This reference only routes receipt updates. It grants no permissions.
    let (args, cue) = match args {
        [rest @ .., "--cue", key] if !rest.is_empty() && identifier(key) => {
            (rest, Some((*key).to_string()))
        }
        _ => (args, None),
    };
    let mut context = Context {
        kind: args[0].into(),
        cue,
        batch: batch.into(),
        expected: None,
        report: None,
        parent: None,
        origin: None,
        comparison: None,
        detached: None,
    };
    let mut turns: Vec<Turn> = Vec::new();
    match args {
        ["run", rest @ ..] => {
            let n = rest.iter().take_while(|s| !s.starts_with("--")).count();
            ensure!((1..=8).contains(&n));
            context.expected = (n > 1).then_some(n);
            let mut project = None;
            for opt in rest[n..].chunks(2) {
                match opt {
                    ["--for", id] if context.origin.is_none() && spaces::key(id) => {
                        context.origin = Some(id.to_string())
                    }
                    ["--project", name] if project.is_none() && journal::allowed(name) => {
                        project = Some(name.to_string())
                    }
                    _ => bail!("option"),
                }
            }
            for pair in &rest[..n] {
                let (device, bot) = pair.split_once(':').ok_or_else(|| anyhow::anyhow!("bot"))?;
                let target = dispatch::approved(rows, device, bot)?;
                ensure!(
                    !turns
                        .iter()
                        .any(|t| t.ticket.device == device && t.ticket.bot == bot)
                );
                let ticket = Ticket {
                    context: context.clone(),
                    session: uuid(),
                    device: device.into(),
                    bot: bot.into(),
                    binding: binding(target),
                    project: project.clone(),
                };
                turns.push(Turn {
                    target,
                    receipt: uuid(),
                    ticket,
                });
            }
        }
        ["resume" | "branch", id] => {
            let dir = dir.ok_or_else(|| anyhow::anyhow!("receipt"))?;
            let mut ticket = load(dir, id)?;
            ensure!(dir.join(format!("{id}.ok")).symlink_metadata()?.is_file());
            let target = dispatch::approved(rows, &ticket.device, &ticket.bot)?;
            ensure!(ticket.binding == binding(target));
            if args[0] == "branch" {
                ticket.session = uuid()
            } else {
                ensure!(!dir.join(format!("{id}.next")).try_exists()?)
            }
            context.parent = Some(id.to_string());
            context.origin = ticket.context.origin;
            ticket.context = context;
            turns.push(Turn {
                target,
                receipt: uuid(),
                ticket,
            });
        }
        _ => bail!("arguments"),
    }
    Ok(turns)
}
impl Turn<'_> {
    fn command(&self) -> String {
        // The only variable in a remote command is an internally generated UUID.
        let id = &self.ticket.session;
        if self.target.profile == Profile::Hermes {
            let create = if self.ticket.context.kind == "resume" {
                ""
            } else {
                " --create-if-missing"
            };
            format!(
                "~/.local/bin/hermes chat --continue cueup-{id}{create} --query-file - --oneshot --quiet"
            )
        } else {
            format!(
                "openclaw.cmd agent --session-key agent:main:cueup-{id} --message-file - --json"
            )
        }
    }
    fn reserve(&self, dir: &Path) -> Result<()> {
        let t = &self.ticket;
        if t.context.kind == "resume" {
            let parent = t.context.parent.as_deref().unwrap();
            save(&dir.join(format!("{parent}.next")), self.receipt.as_bytes())?;
        }
        save(&dir.join(&self.receipt), &serde_json::to_vec(t)?)
    }
    async fn perform(&self, dir: &Path, data: &[u8]) -> Result<String> {
        self.reserve(dir)?;
        let t = &self.ticket;
        journal::record(
            &self.receipt,
            &t.device,
            "start",
            t.project.as_deref(),
            Some(&t.bot),
        )?;
        let result = ssh(self.target, &self.command(), data, 300, 1048576)
            .await
            .and_then(|raw| dispatch::reply(self.target.profile, &raw));
        let phase = if result.is_ok() { "reply" } else { "unknown" };
        journal::record(&self.receipt, &t.device, phase, None, None)?;
        if let Ok(text) = &result {
            save(&dir.join(format!("{}.ok", self.receipt)), b"ok")?;
            // A missing optional report must never downgrade a delivered reply.
            if t.context.expected.is_some()
                && let Some(report) = CheckReport::parse(text)
                && let Ok(data) = serde_json::to_vec(&report)
            {
                let _ = save(&dir.join(format!("{}.check", self.receipt)), &data);
            }
        }
        result
    }
    fn label(&self) -> Value {
        json!({"device":self.ticket.device,"bot":self.ticket.bot,"profile":self.target.profile})
    }
}
async fn compare<F: Future<Output = Result<String>>>(
    batch: &str,
    turns: &[Turn<'_>],
    requests: Vec<F>,
) -> Value {
    let results: Vec<_> = turns
        .iter()
        .zip(join_all(requests).await)
        .map(|(t, result)| {
            let mut item = t.label();
            item["receipt"] = json!(t.receipt);
            item["state"] = json!(if result.is_ok() { "reply" } else { "unknown" });
            if let Ok(reply) = result {
                item["reply"] = json!(reply)
            }
            item
        })
        .collect();
    let mut output = json!({"batch":batch});
    if results.len() > 1 {
        output["comparison"] = json!(if results.iter().any(|r| r["state"] != "reply") {
            "partial"
        } else if results.iter().all(|r| r["reply"] == results[0]["reply"]) {
            "same"
        } else {
            "different"
        });
    }
    output["results"] = Value::Array(results);
    output
}
async fn detach(args: &[&str], data: &[u8], batch: &str) -> Result<Value> {
    let mut cmd = std::process::Command::new(std::env::current_exe()?);
    cmd.args(args)
        .args(["--worker", batch, "--confirm"])
        .stdin(Stdio::piped())
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .process_group(0);
    let mut child = tokio::process::Command::from(cmd).spawn()?;
    let mut stdin = child.stdin.take().unwrap();
    stdin.write_all(data).await?;
    drop(stdin);
    let mut ack = [0u8; 1];
    timeout(
        Duration::from_secs(5),
        child.stdout.take().unwrap().read_exact(&mut ack),
    )
    .await??;
    ensure!(ack == [b'+']);
    Ok(json!({"batch":batch,"state":"received","follow":format!("cueup follow {batch}")}))
}

// A detached worker acknowledges receipt before it probes capacity. Keep its
// batch addressable even if it cannot reserve resources. No turn has run yet.
fn blocked(batch: &str, turns: &[Turn<'_>]) -> Value {
    let results = turns
        .iter()
        .map(|turn| {
            let mut item = turn.label();
            item["state"] = json!("not_dispatched");
            item
        })
        .collect::<Vec<_>>();
    json!({"batch":batch, "reason":"admission_failed","results":results})
}
pub async fn execute(args: &[&str]) -> Result<Value> {
    execute_inner(args, None).await
}

// Only a single, confirmed coordinator CLI relay can supply an in-memory prompt.
pub(crate) async fn board_turn(args: &[&str], prompt: Vec<u8>) -> Result<Value> {
    ensure!(matches!(
        args,
        ["run", _, "--project", _, "--action", _, "--confirm"]
    ));
    execute_inner(args, Some(prompt)).await
}

async fn execute_inner(args: &[&str], prompt: Option<Vec<u8>>) -> Result<Value> {
    let confirmed = args.last() == Some(&"--confirm");
    let args = args.strip_suffix(&["--confirm"]).unwrap_or(args);
    let (args, background, worker, batch) = match args {
        [rest @ .., "--detach"] => (rest, true, false, uuid()),
        [rest @ .., "--worker", batch] if confirmed && identifier(batch) => {
            (rest, false, true, batch.to_string())
        }
        _ => (args, false, false, uuid()),
    };
    let rows = config::load()?;
    let dir = spaces::root("turns", confirmed).ok();
    let (options, base) = crate::guard::Options::parse(args)?;
    let turns = prepare(&rows, &base, &batch, dir.as_deref())?;
    let reservations = turns
        .iter()
        .map(|t| options.request(t.target, &t.receipt, turns.len()))
        .collect::<Result<Vec<_>>>()?;
    if !confirmed {
        return Ok(
            json!({"preview":true,"coordination":crate::guard::preview(&reservations)?,"kind":args[0],"targets":turns.iter().map(Turn::label).collect::<Vec<_>>(),"detached":background}),
        );
    }
    let dir = dir.ok_or_else(|| anyhow::anyhow!("private directory"))?;
    let data = if let Some(bytes) = prompt {
        ensure!(bytes.len() <= 8192);
        bytes
    } else {
        ensure!(!std::io::stdin().is_terminal());
        crate::input(8192)?
    };
    ensure!(!std::str::from_utf8(&data)?.trim().is_empty() && !data.contains(&0));
    if background {
        return detach(args, &data, &batch).await;
    }
    let path = dir.join(format!("{batch}.sock"));
    let socket = if worker {
        let listener = UnixListener::bind(&path)?;
        std::io::stdout().write_all(b"+")?;
        std::io::stdout().flush()?;
        Some(listener)
    } else {
        None
    };
    let result = match crate::guard::acquire(&reservations).await {
        Ok(leases) => {
            let requests = turns
                .iter()
                .zip(&leases)
                .zip(&reservations)
                .map(|((turn, lease), r)| {
                    lease.run(r.resource.starts_with("write-"), turn.perform(&dir, &data))
                })
                .collect();
            compare(&batch, &turns, requests).await
        }
        Err(_) if worker => blocked(&batch, &turns),
        Err(err) => return Err(err),
    };
    if let Some(summary) = result["comparison"].as_str() {
        // This optional receipt hint never stores or hashes a reply.
        let _ = save(&dir.join(format!("{batch}.{summary}")), b"");
    }
    if let Some(listener) = socket {
        let sent = crate::delivery::deliver(listener, &result).await;
        let _ = std::fs::remove_file(path);
        sent?;
        // Avoid writing a reply to the detached worker's closed stdout.
        std::process::exit(0)
    }
    Ok(result)
}
#[cfg(test)]
mod tests {
    use super::*;
    fn rows() -> Vec<Target> {
        config::parse(
            br#"[
            {"id":"lab","profile":"hermes","alias":"demo-one","dispatch":true,"name":"Lab"},
            {"id":"pc","profile":"openclaw","alias":"demo-two","dispatch":true,"name":"PC"},
            {"id":"off","profile":"hermes","alias":"demo-three","name":"Off"}
        ]"#,
        )
        .unwrap()
    }
    #[test]
    fn optional_batch_reports_reject_free_text_and_do_not_grant_acceptance() {
        for raw in [
            r#"{"version":"01.2.3","check":"pass"}"#,
            r#"{"version":"1.2.3","check":"yes"}"#,
            r#"{"version":"1.2.3","check":"pass","note":"text"}"#,
        ] {
            assert!(CheckReport::parse(raw).is_none());
        }
        let rows = rows();
        let turns = prepare(&rows, &["run", "lab:main", "pc:main"], &uuid(), None).unwrap();
        let mut context = turns[0].ticket.context.clone();
        assert_eq!(context.expected, Some(2));
        context.report = CheckReport::parse(r#"{"version":"1.2.3","check":"pass"}"#);
        assert!(context.report.is_some());
        context.validate("review").unwrap();
        assert!(context.validate("accepted").is_err());
        context.expected = None;
        assert!(context.validate("review").is_err());
    }
    #[test]
    fn blocked_batch_does_not_invent_replies_or_receipts() {
        let rows = rows();
        let batch = uuid();
        let turns = prepare(&rows, &["run", "lab:main", "pc:main"], &batch, None).unwrap();
        let result = blocked(&batch, &turns);
        assert_eq!(result["batch"], batch);
        assert_eq!(result["reason"], "admission_failed");
        let items = result["results"].as_array().unwrap();
        assert_eq!(items.len(), 2);
        for item in items {
            assert_eq!(item["state"], "not_dispatched");
            assert!(item.get("reply").is_none() && item.get("receipt").is_none());
        }
    }
    #[test]
    fn dialogue_reference_is_validated_and_not_sent_to_worker() {
        let rows = rows();
        let batch = uuid();
        let cue = uuid();
        let t = prepare(&rows, &["run", "lab:main", "--cue", &cue], &batch, None).unwrap();
        assert_eq!(t[0].ticket.context.cue.as_deref(), Some(cue.as_str()));
        assert!(!t[0].command().contains(&cue));
        assert!(prepare(&rows, &["run", "lab:main", "--cue", "bad"], &batch, None).is_err());
        assert!(prepare(&rows, &["run", "off:main", "--cue", &cue], &batch, None).is_err());
    }
    #[test]
    fn validate_all_before_fanout() {
        let rows = rows();
        let batch = uuid();
        for args in [
            vec!["run", "lab:main", "off:main"],
            vec!["run", "lab:main", "lab:main"],
            vec!["run", "pc:main", "--for", "../x"],
            vec!["run", "lab:missing"],
            vec!["run", "lab:main", "--project", "bad;arg"],
            vec!["run", "lab:main", "--confirm"],
            vec!["resume", "../../file"],
            vec!["run"],
        ] {
            assert!(prepare(&rows, &args, &batch, None).is_err());
        }
        let turns = prepare(
            &rows,
            &[
                "run",
                "lab:main",
                "lab:cu-abcdefabcdefabcd",
                "pc:main",
                "--project",
                "QA",
                "--for",
                "1234567890abcdef",
            ],
            &batch,
            None,
        )
        .unwrap();
        assert_ne!(turns[0].command(), turns[1].command());
        assert!(turns[0].command().contains("--create-if-missing"));
        assert!(
            turns[2]
                .command()
                .contains("--session-key agent:main:cueup-")
        );
        for t in turns {
            assert_eq!(t.ticket.context.batch, batch);
            assert!(!t.command().contains("QA"));
            assert!(
                !serde_json::to_string(&t.ticket.context)
                    .unwrap()
                    .contains(&t.ticket.session)
            );
        }
    }
    #[test]
    fn resume_revalidates_and_branches_do_not_take_over_parent() {
        let rows = rows();
        let dir = spaces::private(std::env::temp_dir().join(uuid()), true).unwrap();
        let first = prepare(&rows, &["run", "lab:main"], &uuid(), None)
            .unwrap()
            .pop()
            .unwrap();
        first.reserve(&dir).unwrap();
        let id = first.receipt.as_str();
        let args = ["resume", id];
        assert!(prepare(&rows, &args, &uuid(), Some(&dir)).is_err());
        save(&dir.join(format!("{id}.ok")), b"ok").unwrap();
        let mut changed = rows.clone();
        changed[0].dispatch = Some(false);
        assert!(prepare(&changed, &args, &uuid(), Some(&dir)).is_err());
        changed[0].dispatch = Some(true);
        changed[0].alias = Some("another".into());
        assert!(prepare(&changed, &args, &uuid(), Some(&dir)).is_err());
        let branch = prepare(&rows, &["branch", id], &uuid(), Some(&dir))
            .unwrap()
            .pop()
            .unwrap();
        assert_ne!(branch.ticket.session, first.ticket.session);
        assert_eq!(branch.ticket.context.parent.as_deref(), Some(id));
        branch.reserve(&dir).unwrap();
        let resume = prepare(&rows, &args, &uuid(), Some(&dir))
            .unwrap()
            .pop()
            .unwrap();
        let race = prepare(&rows, &args, &uuid(), Some(&dir))
            .unwrap()
            .pop()
            .unwrap();
        assert_eq!(resume.ticket.session, first.ticket.session);
        assert!(!resume.command().contains("--create-if-missing"));
        resume.reserve(&dir).unwrap();
        assert!(race.reserve(&dir).is_err());
        assert!(prepare(&rows, &args, &uuid(), Some(&dir)).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }
    #[tokio::test]
    async fn compare_preserves_order_and_partial_failure() {
        let rows = rows();
        let batch = uuid();
        let turns = prepare(&rows, &["run", "lab:main", "pc:main"], &batch, None).unwrap();
        let barrier = tokio::sync::Barrier::new(2);
        let requests = (0..2)
            .map(|i| {
                let b = &barrier;
                async move {
                    b.wait().await;
                    if i == 0 {
                        bail!("sensitive transport error")
                    }
                    Ok("answer".into())
                }
            })
            .collect();
        let result = timeout(Duration::from_secs(1), compare(&batch, &turns, requests))
            .await
            .unwrap();
        assert_eq!(result["comparison"], "partial");
        for (other, expected) in [("answer", "same"), ("other", "different")] {
            let replies = ["answer", other]
                .into_iter()
                .map(|v| std::future::ready(Ok(v.into())))
                .collect();
            assert_eq!(
                compare(&batch, &turns, replies).await["comparison"],
                expected
            );
        }
        assert_eq!(result["results"][0]["state"], "unknown");
        assert_eq!(result["results"][1]["reply"], "answer");
        assert!(!result.to_string().contains("sensitive"));
    }
}
