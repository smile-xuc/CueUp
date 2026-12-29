//! Low-risk recovery only owns CueUp's read path. An observation, reply or
//! board file can never supply a command, an endpoint or a job to execute.
use super::*;
use crate::collect::Part;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Assessment {
    pub(super) failure_at: i64,
    fault: Fault,
}
impl Assessment {
    pub(super) fn valid(&self, case: &Case) -> bool {
        matches!(case.fault, Fault::Schedule | Fault::Update)
            && (case.failure_at..253402300800000).contains(&self.failure_at)
            && matches!(
                self.fault,
                Fault::Auth
                    | Fault::AuthLocked
                    | Fault::Network
                    | Fault::Timeout
                    | Fault::Limit
                    | Fault::Delivery
                    | Fault::Invalid
            )
    }
    fn note(&self) -> String {
        let action = match self.fault {
            Fault::Auth | Fault::AuthLocked => "需要核对原机的服务授权。未改凭据，也没有重跑。",
            Fault::Delivery => "先核对收件记录，避免重复发送。",
            Fault::Invalid => "需要核对原机返回的数据格式。没有重跑。",
            _ => "我会继续核对原计划的运行结果，不重复执行。",
        };
        format!("我查了这次运行的记录，发现{}。{action}", self.fault.label())
    }
}
pub(super) async fn inspect(grant: &str, r: &Target, s: &Signal) -> Result<Option<Fault>> {
    let Some(key) = &s.job_hash else {
        return Ok(None);
    };
    if r.id != s.case.origin || r.schedules != Some(true) {
        return Ok(None);
    }
    let source = match r.profile {
        Profile::Hermes => ".hermes",
        Profile::OpenClaw => ".openclaw",
        _ => return Ok(None),
    };
    ensure!(key.len() == 32 && key.bytes().all(|c| c.is_ascii_hexdigit()));
    let code = format!(
        "SOURCE = '{source}'\nWHEN = {}\nTITLE_HASH = '{key}'\n{}",
        s.case.failure_at / 1000,
        include_str!("../diagnose.py")
    );
    Ok(diagnosis(&python(grant, r, &code).await?))
}
fn eligible(t: &Thread, s: &Signal) -> bool {
    let Some(c) = &t.automation else { return false };
    s.job_hash.is_some()
        && t.task.as_ref() == Some(&s.task)
        && matches!(c.fault, Fault::Schedule | Fault::Update)
        && c.fault == s.case.fault
        && c.origin == s.case.origin
        && c.source == s.case.source
        && c.stage == Stage::Hold
        && c.recovered_at.is_none()
        && s.case.failure_at >= c.failure_at
        && c.assessment
            .as_ref()
            .is_none_or(|a| s.case.failure_at > a.failure_at)
        && t.events
            .iter()
            .rev()
            .find(|e| e.kind != Kind::Note)
            .is_some_and(|e| e.kind == Kind::Claim)
        && !t
            .events
            .iter()
            .any(|e| matches!(e.kind, Kind::Approve | Kind::Return))
}
pub(super) fn annotate(t: &mut Thread, failure_at: i64, fault: Fault) -> Result<()> {
    let a = Assessment { failure_at, fault };
    t.events.push(Event {
        actor: t.to.clone(),
        at: now(),
        kind: Kind::Note,
        text: a.note(),
        receipt: None,
        evidence: None,
    });
    t.automation.as_mut().context("manual")?.assessment = Some(a);
    t.validate()
}

// An owner comment must neither dispatch more agents nor freeze evidence on
// yesterday's failure. Match again after the read to avoid racing an operator.
pub(super) async fn catch_up(
    scans: &Arc<Refresh>,
    p: &State,
    rows: &[Target],
    board: &Board,
    queue: &[Signal],
) -> Result<()> {
    let policy = guard::Policy::get()?;
    for s in queue.iter().filter(|s| s.job_hash.is_some()) {
        let mut matches = board.iter().filter(|t| eligible(t, s));
        let Some(t) = matches.next() else { continue };
        if matches.next().is_some() || repeat_schedule(t, s) {
            continue;
        }
        let Some(r) = rows.iter().find(|r| r.id == s.case.origin && p.matches(r)) else {
            continue;
        };
        if !ready(&scans.read(), r) || !guard::status()?.idle_host(&policy, &r.id) {
            continue;
        }
        if !current(&p.grant, r)
            || store::read::<State>(STATE)?
                .project_epoch(&t.project)
                .is_none()
        {
            continue;
        }
        let Ok(Some(fault)) = inspect(&p.grant, r, s).await else {
            continue;
        };
        let current = store::read::<State>(STATE)?;
        if !current.repair || current.grant != p.grant || !current.matches(r) {
            break;
        }
        if !problems(&scans.read(), rows, now())
            .iter()
            .any(|new| new.case.key == s.case.key && new.job_hash == s.job_hash)
        {
            continue;
        }
        store::edit(FILE, |b: &mut Board| {
            if let Some(live) = b
                .iter_mut()
                .find(|v| v.id == t.id && v.events.len() == t.events.len() && eligible(v, s))
            {
                annotate(live, s.case.failure_at, fault)?;
            }
            Ok(())
        })?;
    }
    Ok(())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Source {
    Link,
    Schedules,
    Projects,
    Activity,
}
impl Source {
    fn part(self) -> Part {
        match self {
            Self::Link => Part::Check,
            Self::Schedules => Part::Schedules,
            Self::Projects => Part::Projects,
            Self::Activity => Part::Activity,
        }
    }
    // Only missing data warrants a read retry. A failed business run in a
    // healthy feed, an identity error or an invalid fragment is never retried.
    fn missing(self, live: &Live, id: &str) -> Option<bool> {
        let c = live.checks.iter().find(|c| c.id == id)?;
        let d = live.snapshot.devices.iter().find(|d| d.id == id)?;
        if !c.pending.is_empty() || c.failed || !fresh(c.checked_at.as_deref()?, now()) {
            return None;
        }
        if self == Self::Link && c.error == Some("timeout") {
            return Some(true);
        }
        if c.error.is_some() || d.link != "reachable" || d.check == "unknown" {
            return None;
        }
        match self {
            Self::Link => Some(false),
            Self::Schedules => (!d.schedules.is_empty()).then(|| {
                d.schedules
                    .iter()
                    .any(|g| g.stale || g.jobs.is_none() || !fresh(&g.as_of, now()))
            }),
            Self::Projects => {
                let mut runs = live
                    .snapshot
                    .runs
                    .iter()
                    .filter(|r| r.device == id && r.source == "monitor")
                    .peekable();
                runs.peek()?;
                Some(runs.any(|r| {
                    r.state == "stale"
                        || !matches!(&r.metrics,Some(Some(m)) if fresh(&m.as_of,now()))
                }))
            }
            Self::Activity => {
                Some(!matches!(d.activity.as_ref()?,Some(a) if !a.stale && fresh(&a.as_of,now())))
            }
        }
    }
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Outcome {
    at: i64,
    source: Source,
    verified: bool,
}

fn allowed(p: &State, grant: &str, r: &Target) -> bool {
    p.repair && p.grant == grant && p.matches(r)
}
fn current(grant: &str, r: &Target) -> bool {
    store::read::<State>(STATE).is_ok_and(|p| allowed(&p, grant, r))
        && config::load().is_ok_and(|rows| {
            rows.iter().any(|v| {
                v.id == r.id
                    && identity(v).is_ok()
                    && identity(v).ok() == identity(r).ok()
                    && v.schedules == r.schedules
                    && v.observe == r.observe
                    && v.launch_agents == r.launch_agents
            })
        })
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Policy {
    pub(super) key: String,
    patch: Repair,
}

// Numeric parameters only, produced by Repair::build and approved in this
// very investigation. Never rehydrate executable actions from a thread.
pub(super) fn install(grant: &str, s: &Signal, patch: &Repair) -> Result<bool> {
    ensure!(patch.valid() && patch == &Repair::build(s));
    let rows = config::load()?;
    let Some(r) = rows.iter().find(|r| r.id == s.case.origin) else {
        return Ok(false);
    };
    if !current(grant, r) {
        return Ok(false);
    }
    store::edit(STATE, |p: &mut State| {
        if !allowed(p, grant, r) || p.project_epoch(&s.project).is_none() {
            return Ok(false);
        }
        p.policies.insert(
            r.id.clone(),
            Policy {
                key: s.case.key.clone(),
                patch: patch.clone(),
            },
        );
        Ok(true)
    })
}

async fn restore(
    scans: &Arc<Refresh>,
    id: &str,
    source: Source,
    base_ms: u32,
    unresolved: bool,
    allowed: impl Fn() -> bool,
) -> Option<Outcome> {
    if !(250..=5000).contains(&base_ms) {
        return None;
    }
    // If the next survey returns fresh data after a failed repair it is the
    // first good sample. Confirm it once before clearing the warning.
    let mut good = match source.missing(&scans.read(), id)? {
        true => 0,
        false if unresolved => 1,
        false => return None,
    };
    for factor in 1..=(2 - good) {
        tokio::time::sleep(Duration::from_millis(u64::from(base_ms) * factor)).await;
        // A concurrent successful refresh makes this repair unnecessary.
        if !allowed() || source.missing(&scans.read(), id) != Some(good == 0) {
            return None;
        }
        let waits = scans.start_parts(Some(id), Some(source.part()))?;
        if Refresh::wait(waits).await.is_err() {
            break;
        }
        match source.missing(&scans.read(), id) {
            Some(false) => good += 1,
            Some(true) => good = 0,
            None => break,
        }
    }
    Some(Outcome {
        at: now(),
        source,
        verified: good == 2,
    })
}

pub(super) async fn heal(scans: &Arc<Refresh>, p: &State, workers: &[&Target]) -> Result<()> {
    let policy = guard::Policy::get()?;
    let jobs = workers.iter().map(|&r| async {
        let delay = p
            .policies
            .get(&r.id)
            .map(|v| &v.patch)
            .filter(|v| v.valid())
            .map_or(1000, |v| v.base_ms);
        for source in [
            Source::Link,
            Source::Schedules,
            Source::Projects,
            Source::Activity,
        ] {
            let allowed = || {
                current(&p.grant, r) && guard::status().is_ok_and(|l| l.idle_host(&policy, &r.id))
            };
            let unresolved = p
                .fixes
                .get(&r.id)
                .is_some_and(|v| !v.verified && v.source == source);
            if let Some(outcome) = restore(scans, &r.id, source, delay, unresolved, allowed).await {
                store::edit(STATE, |s: &mut State| {
                    if self::allowed(s, &p.grant, r) {
                        if !outcome.verified {
                            s.policies.remove(&r.id);
                        }
                        s.fixes.insert(r.id.clone(), outcome);
                    }
                    Ok(())
                })?;
                // At most one targeted repair per device per survey.
                break;
            }
        }
        Ok::<_, anyhow::Error>(())
    });
    for result in futures_util::future::join_all(jobs).await {
        result?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{collect::Update, model::iso, refresh::Scan};
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn example() -> Target {
        config::parse(br#"[{"id":"lab","name":"Lab","profile":"hermes","alias":"demo-lab","schedules":true,"dispatch":true}]"#).unwrap().remove(0)
    }

    #[test]
    fn comments_allow_only_evidence_for_the_matching_parked_job() {
        let mut s = signal(
            "lab",
            &["job", "lab", "hermes", "scan"],
            "",
            &iso(now() - 20000),
            Fault::Schedule,
            "check",
            "demo",
        );
        s.job_hash = Some(hash("scan"));
        let mut c = s.case.clone();
        c.stage = Stage::Hold;
        let mut t = Thread {
            followups: vec![],
            article: None,
            id: hash("thread"),
            project: s.project.clone(),
            title: s.title.clone(),
            from: "lab:main".into(),
            to: "test:main".into(),
            task: Some(s.task.clone()),
            automation: Some(c),
            events: vec![
                ("lab:main", Kind::Ask),
                ("test:main", Kind::Claim),
                (HUMAN, Kind::Note),
            ]
            .into_iter()
            .map(|(actor, kind)| Event {
                actor: actor.into(),
                kind,
                at: now(),
                text: "check".into(),
                receipt: None,
                evidence: None,
            })
            .collect(),
        };
        t.validate().unwrap();
        s.case.failure_at += 1000;
        assert!(!repeat_schedule(&t, &s));
        assert!(eligible(&t, &s));
        annotate(&mut t, s.case.failure_at, Fault::AuthLocked).unwrap();
        assert_eq!(t.events[2].actor, HUMAN);
        assert!(t.events[3].receipt.is_none());
        assert!(!eligible(&t, &s));
        s.case.failure_at += 1000;
        assert!(eligible(&t, &s));
        s.case.origin = "another".into();
        assert!(!eligible(&t, &s));
        s.case.origin = "lab".into();
        t.automation.as_mut().unwrap().stage = Stage::Stopped;
        assert!(!eligible(&t, &s));
        t.automation.as_mut().unwrap().stage = Stage::Hold;
        t.events.last_mut().unwrap().kind = Kind::Return;
        assert!(!eligible(&t, &s));
    }

    fn collector(
        reads: Arc<AtomicUsize>,
        failures: usize,
        error: Option<&'static str>,
    ) -> Arc<Refresh> {
        let scan: Scan = Arc::new(move |_, part| {
            let reads = reads.clone();
            Box::pin(async move {
                match part {
                    Part::Check => Update::Check {
                        link: "reachable",
                        check: "process",
                        sessions: None,
                        error,
                    },
                    Part::Schedules => {
                        let n = reads.fetch_add(1, Ordering::SeqCst);
                        let jobs = (n >= failures).then(|| {
                            serde_json::from_value(json!([{
                                "title":"example","mode":"enabled","rate":"custom","result":"error",
                                "lastAt":iso(now()-60000),"nextAt":null
                            }]))
                            .unwrap()
                        });
                        Update::Schedules(vec![model::Group {
                            source: "hermes".into(),
                            jobs,
                            as_of: iso(now()),
                            stale: n < failures,
                        }])
                    }
                    _ => panic!("wrong component"),
                }
            })
        });
        Refresh::with_scan(
            Snapshot {
                schema: 1,
                captured_at: iso(now()),
                devices: vec![example().device()],
                runs: vec![],
            },
            vec![vec![Part::Check, Part::Schedules]],
            scan,
        )
        .unwrap()
    }

    #[tokio::test]
    async fn restore_missing_feed_verifies_twice_and_leaves_business_failure_visible() {
        for failures in [1, 2, 3] {
            let reads = Arc::new(AtomicUsize::new(0));
            let scans = collector(reads.clone(), failures, None);
            Refresh::wait(scans.start(None).unwrap()).await.unwrap();
            let result = restore(&scans, "lab", Source::Schedules, 250, false, || true)
                .await
                .unwrap();
            assert_eq!(result.verified, failures == 1);
            assert_eq!(reads.load(Ordering::SeqCst), 3);
            if failures == 2 {
                Refresh::wait(scans.start(None).unwrap()).await.unwrap();
                let recheck = restore(&scans, "lab", Source::Schedules, 250, true, || true)
                    .await
                    .unwrap();
                assert!(recheck.verified);
                assert_eq!(reads.load(Ordering::SeqCst), 5);
            }
            if failures == 1 {
                assert_eq!(observations(&scans.read().snapshot, now()).len(), 1);
                assert!(
                    restore(&scans, "lab", Source::Schedules, 250, false, || true)
                        .await
                        .is_none()
                );
            }
        }
    }

    #[tokio::test]
    async fn stop_on_permission_change_or_identity_error() {
        for error in [None, Some("identity")] {
            let reads = Arc::new(AtomicUsize::new(0));
            let scans = collector(reads.clone(), 1, error);
            Refresh::wait(scans.start(None).unwrap()).await.unwrap();
            assert!(
                restore(&scans, "lab", Source::Schedules, 250, false, || error
                    .is_some())
                .await
                .is_none()
            );
            assert_eq!(reads.load(Ordering::SeqCst), 1);
        }
    }
}
