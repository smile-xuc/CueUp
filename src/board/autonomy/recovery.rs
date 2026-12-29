//! A deadline ends the caller's wait, not necessarily the remote work.
//! Never retry a prompt here. Only the original SSH child or fixed, read-only
//! observations on the enrolled worker can end an uncertain reservation.
use super::*;
use crate::guard::recovery::{Evidence, Pending, Watch};
use std::future::Future;

const DRAIN_SECONDS: u64 = 90;
const PROBE: &str = include_str!("recovery.py");

#[derive(Clone, Copy)]
pub(super) enum Invocation {
    Assistant,
    Probe,
}

fn binding(grant: &str, row: &Target) -> Result<String> {
    Ok(hash(&format!("recovery/v1/{grant}/{}", identity(row)?)))
}

fn exited<T>(r: &Result<T>, foreground: bool) -> bool {
    match r {
        Ok(_) => true,
        Err(err) => foreground && err.is::<crate::process::UnsuccessfulExit>(),
    }
}

// Keeping the original future alive does not launch a second command. Only
// wait for it if we actually reached the deadline, never after early rejection.
async fn supervise(
    lease: guard::Lease,
    foreground: bool,
    deadline: Duration,
    before: impl FnOnce() -> Result<()>,
    job: impl Future<Output = Result<Vec<u8>>> + Send + 'static,
) -> Result<Vec<u8>> {
    let mut remote = Box::pin(job);
    let mut started = false;
    let mut timed_out = false;
    let result = lease
        .run(false, async {
            before()?;
            started = true;
            match tokio::time::timeout(deadline, &mut remote).await {
                Ok(out) => out,
                Err(timeout) => {
                    timed_out = true;
                    Err(timeout.into())
                }
            }
        })
        .await;
    if timed_out {
        tokio::spawn(async move {
            if exited(&remote.await, foreground) {
                let _ = lease.observed(Evidence::LateExit);
            }
        });
    } else if !started {
        let _ = lease.observed(Evidence::NotStarted);
    } else if result.is_err() && exited(&result, foreground) {
        let _ = lease.observed(Evidence::CommandExit);
    }
    result
}

pub(super) async fn turn(
    grant: &str,
    row: &Target,
    action: &str,
    kind: Invocation,
    request: (String, String, u64, usize),
    before: impl FnOnce() -> Result<()>,
) -> Result<Vec<u8>> {
    let (cmd, input, seconds, limit) = request;
    let assistant = matches!(kind, Invocation::Assistant);
    let watch = Watch {
        binding: binding(grant, row)?,
        hermes_session: assistant && row.profile == Profile::Hermes,
    };
    let lease = guard::autonomous(&row.id, action, watch)?;
    // The Windows bridge can fail while a gateway operation is still pending.
    let foreground = !assistant || row.profile != Profile::OpenClaw;
    let worker = row.clone();
    supervise(
        lease,
        foreground,
        Duration::from_secs(seconds),
        before,
        async move {
            ssh(
                &worker,
                &cmd,
                input.as_bytes(),
                seconds + DRAIN_SECONDS,
                limit,
            )
            .await
        },
    )
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Observation {
    clock: i64,
    uptime: u64,
    sessions: Option<u32>,
    ended: Option<i64>,
    active: Option<bool>,
}

fn evidence(
    o: &Observation,
    start: i64,
    uncertain: i64,
    time: i64,
    session: bool,
) -> Option<Evidence> {
    if start <= 0
        || uncertain < start
        || time.saturating_sub(uncertain) < 60_000
        || time.abs_diff(o.clock) > 15_000
    {
        return None;
    }
    // Require boot AFTER the failure or last expiry, never just after admission.
    if o.uptime.saturating_add(30_000) < (time - uncertain) as u64 {
        return Some(Evidence::Reboot);
    }
    if session
        && o.sessions == Some(1)
        && o.active == Some(false)
        && o.ended.is_some_and(|t| t >= start && t <= o.clock)
    {
        return Some(Evidence::SessionEnded);
    }
    None
}

fn probe_allowed(p: &State, row: &Target, session: bool) -> Result<()> {
    permitted(&p.grant, row)?;
    ensure!(config::load()?.iter().any(|r| r.id == row.id
        && p.matches(r)
        && r.capabilities == Some(true)
        && (!session || r.observe == Some(true))));
    Ok(())
}

async fn reconcile(p: &State, row: &Target, item: Pending) -> Result<()> {
    ensure!(p.matches(row) && binding(&p.grant, row)? == item.watch.binding);
    let session =
        item.watch.hermes_session && row.profile == Profile::Hermes && row.observe == Some(true);
    probe_allowed(p, row, session)?;
    ensure!(row.capabilities == Some(true) && crate::nearby::trusted(row).await);
    let cmd = match row.profile {
        Profile::Hermes | Profile::Linux => "python3 -I -B -",
        Profile::OpenClaw => "python -I -B -",
        _ => bail!("not a worker"),
    };
    let script = format!(
        "START_MS={}\nSESSION={}\n{PROBE}",
        item.started,
        u8::from(session)
    );
    let raw = ssh(row, cmd, script.as_bytes(), 8, 256).await?;
    let observation: Observation = serde_json::from_slice(&raw)?;
    if let Some(proof) = evidence(&observation, item.started, item.uncertain, now(), session) {
        item.finish(proof, || probe_allowed(p, row, session))?;
    }
    Ok(())
}

pub(super) async fn sweep(rows: &[Target], p: &State) {
    let Ok(ledger) = guard::status() else { return };
    let time = now();
    let candidates = ledger.interrupted(time);
    let jobs = candidates
        .into_iter()
        .filter(|item| time.saturating_sub(item.uncertain) >= 60_000)
        .filter_map(|item| {
            rows.iter()
                .find(|r| r.id == item.device)
                .map(|row| reconcile(p, row, item))
        });
    // A failed or inconclusive observation leaves that one reservation intact.
    futures_util::future::join_all(jobs).await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remote_proof_requires_unique_closed_session_or_a_later_boot() {
        let mut o = Observation {
            clock: 1_000_000,
            uptime: 9_000_000,
            sessions: Some(1),
            ended: Some(233_000),
            active: Some(false),
        };
        let result = |o: &Observation| evidence(o, 100_000, 220_000, 1_000_000, true);
        assert_eq!(result(&o), Some(Evidence::SessionEnded));
        assert_eq!(evidence(&o, 100_000, 220_000, 1_000_000, false), None);
        o.active = Some(true);
        assert_eq!(result(&o), None);
        o.active = Some(false);
        o.sessions = Some(2);
        assert_eq!(result(&o), None);
        o.ended = None;
        o.sessions = Some(1);
        assert_eq!(result(&o), None);
        o.uptime = 800_000; // boot after start but before failure
        assert_eq!(result(&o), None);
        o.uptime = 100_000;
        assert_eq!(result(&o), Some(Evidence::Reboot));
        o.clock = 2_000_000;
        assert_eq!(result(&o), None);
        assert!(
            serde_json::from_str::<Observation>(r#"{"clock":1,"uptime":5,"extra":true}"#).is_err()
        );
    }

    #[tokio::test]
    async fn transport_failures_and_bridge_errors_are_not_exit_proof() {
        for (status, proven) in [(1, true), (124, true), (255, false)] {
            let mut cmd = tokio::process::Command::new("/bin/sh");
            cmd.args(["-c", &format!("exit {status}")]);
            let outcome = crate::process::run(cmd, &[], 1, 16).await;
            assert_eq!(exited(&outcome, true), proven);
            assert!(!exited(&outcome, false));
        }
    }

    // Run the real private ledger in a separate process. Do not change HOME
    // for parallel test threads or contact a real worker.
    #[tokio::test]
    async fn a_late_reply_unlocks_once_without_replaying_the_task() {
        if std::env::var_os("CUEUP_RECOVERY_FIXTURE").is_none() {
            let home = std::env::temp_dir().join(Uuid::new_v4().simple().to_string());
            let root = home.join(".local/share/CueUp/guide");
            use std::os::unix::fs::DirBuilderExt;
            std::fs::DirBuilder::new()
                .recursive(true)
                .mode(0o700)
                .create(&root)
                .unwrap();
            let status=std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact","board::autonomy::recovery::tests::a_late_reply_unlocks_once_without_replaying_the_task"])
                .env_clear().env("HOME",&home).env("CUEUP_RECOVERY_FIXTURE",&home)
                .status().unwrap();
            assert!(status.success() && root.join("operations.json").exists());
            std::fs::remove_dir_all(home).unwrap();
            return;
        }
        let test_home =
            std::path::PathBuf::from(std::env::var_os("CUEUP_RECOVERY_FIXTURE").unwrap());
        assert_eq!(
            config::directory().unwrap(),
            test_home.join(".local/share/CueUp")
        );
        assert!(sessions::identifier(
            test_home.file_name().unwrap().to_str().unwrap()
        ));
        assert!(
            !test_home
                .join(".local/share/CueUp/guide/operations.json")
                .exists()
        );
        let watch = Watch {
            binding: "test".into(),
            hermes_session: true,
        };
        let reserve =
            || guard::autonomous("lab", &Uuid::new_v4().simple().to_string(), watch.clone());
        let current = || guard::status().unwrap().summary(now())[0].clone();
        let (send, receive) = tokio::sync::oneshot::channel::<()>();
        let task = async move {
            receive.await.unwrap();
            Ok(vec![1])
        };
        let result = supervise(
            reserve().unwrap(),
            true,
            Duration::from_millis(15),
            || Ok(()),
            task,
        )
        .await;
        assert!(result.is_err());
        assert_eq!(current()["state"], "unknown");
        assert!(reserve().is_err());
        send.send(()).unwrap();
        tokio::time::timeout(Duration::from_secs(2), async {
            while current()["state"] == "unknown" {
                tokio::task::yield_now().await
            }
        })
        .await
        .unwrap();
        assert_eq!(current()["state"], "stopped");
        assert_eq!(current()["releasedBy"], "lateExit");
        let job = async { panic!("must not launch after preflight rejection") };
        assert!(
            supervise(
                reserve().unwrap(),
                true,
                Duration::from_secs(1),
                || bail!("gate"),
                job
            )
            .await
            .is_err()
        );
        assert_eq!(current()["releasedBy"], "notStarted");
        let outcome = supervise(
            reserve().unwrap(),
            true,
            Duration::from_secs(1),
            || Ok(()),
            async { bail!("lost") },
        )
        .await;
        assert!(outcome.is_err() && reserve().is_err());
        let pending = guard::status().unwrap().interrupted(now()).remove(0);
        assert!(
            pending
                .finish(Evidence::SessionEnded, || bail!("revoked"))
                .is_err()
        );
        assert!(reserve().is_err());
        pending.finish(Evidence::SessionEnded, || Ok(())).unwrap();
        assert_eq!(current()["releasedBy"], "sessionEnded");
        let next = reserve().unwrap();
        assert!(pending.finish(Evidence::Reboot, || Ok(())).is_err());
        assert_eq!(current()["state"], "held");
        next.run(false, async { Ok(()) }).await.unwrap();
        assert_eq!(current()["state"], "reply");
    }
}
