//! Live progress stays separate from the portable snapshot and never contains targets or raw errors.
use crate::{
    collect::{self, Part, Update},
    config::Target,
    model::{Snapshot, iso, now, old},
    projects::Project,
};
use anyhow::{Result, ensure};
use futures_util::future::BoxFuture;
use serde::Serialize;
use std::{
    sync::{Arc, Mutex},
    time::Instant,
};
use tokio::sync::watch;

pub type Scan = Arc<dyn Fn(usize, Part) -> BoxFuture<'static, Update> + Send + Sync>;
type Waiter = watch::Receiver<Option<bool>>;

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Diagnostic {
    pub id: String,
    pub pending: Vec<Part>,
    pub checked_at: Option<String>,
    pub last_success_at: Option<String>,
    pub check_ms: Option<u64>,
    pub version_ms: Option<u64>,
    pub version_failed: bool,
    pub equipment: Option<crate::equipment::Equipment>,
    pub equipment_failed: bool,
    #[serde(skip)]
    pub models: Option<Vec<crate::inference::Model>>,
    pub models_at: i64,
    pub models_failed: bool,
    pub activity_ms: Option<u64>,
    pub schedules_ms: Option<u64>,
    pub projects_ms: Option<u64>,
    pub error: Option<&'static str>,
    pub failed: bool,
}

#[derive(Clone, Serialize)]
pub struct Live {
    pub snapshot: Snapshot,
    pub checks: Vec<Diagnostic>,
}
impl Live {
    // Refreshing one device must not renew any other device's five-minute TTL.
    fn expire(&mut self, time: i64) {
        for (d, info) in self.snapshot.devices.iter_mut().zip(&self.checks) {
            if info.checked_at.as_ref().is_some_and(|t| old(t, time)) {
                d.link = "unknown".into();
                d.check = "unknown".into();
                d.sessions = None;
            }
            if let Some(Some(activity)) = &mut d.activity {
                activity.stale |= old(&activity.as_of, time);
            }
            for group in &mut d.schedules {
                group.stale |= old(&group.as_of, time);
            }
        }
    }

    fn apply(&mut self, index: usize, update: Update, elapsed: u64) -> Result<()> {
        // Only publish a validated fragment. Parallel completions always merge into
        // the latest state instead of overwriting each other's results.
        let mut next = self.snapshot.clone();
        let mut info = self.checks[index].clone();
        let d = &mut next.devices[index];
        let at = iso(now());
        match update {
            Update::Check {
                link,
                check,
                sessions,
                error,
            } => {
                d.link = link.into();
                d.check = check.into();
                d.sessions = sessions;
                info.checked_at = Some(at.clone());
                if error.is_none() {
                    info.last_success_at = Some(at.clone());
                }
                info.check_ms = Some(elapsed);
                info.error = error;
            }
            Update::Models(value) => {
                info.models_at = now();
                info.models_failed = value.is_none();
                info.models = value;
            }
            Update::Equipment(value) => {
                info.equipment_failed = value.is_none();
                if value.is_some() {
                    info.equipment = value;
                }
            }
            Update::Version(value) => {
                info.version_ms = Some(elapsed);
                info.version_failed = value.is_none();
                if let (Some(node), Some(version)) = (&mut d.node, value) {
                    node.version = Some(version);
                    node.version_at = Some(at.clone());
                }
            }
            Update::Activity(data) => {
                d.activity = Some(data);
                info.activity_ms = Some(elapsed);
            }
            Update::Schedules(groups) => {
                d.schedules = groups;
                info.schedules_ms = Some(elapsed);
            }
            Update::Projects(runs) => {
                ensure!(
                    runs.iter()
                        .all(|r| r.device == d.id && r.source == "monitor")
                );
                next.runs
                    .retain(|r| r.device != d.id || r.source != "monitor");
                next.runs.extend(runs);
                next.runs
                    .sort_by_key(|r| next.devices.iter().position(|v| v.id == r.device));
                info.projects_ms = Some(elapsed);
            }
        }
        next.captured_at = at;
        next.normalize();
        next.reconcile(&self.snapshot);
        next.validate()?;
        self.snapshot = next;
        self.checks[index] = info;
        Ok(())
    }
}

struct State {
    live: Live,
    active: Vec<Vec<Option<Waiter>>>,
    last_version: Vec<Option<Instant>>,
}
pub struct Refresh {
    plans: Vec<Vec<Part>>,
    scan: Scan,
    state: Mutex<State>,
}
impl Refresh {
    pub fn new(rows: Vec<Target>, projects: &'static [Project]) -> Result<Arc<Self>> {
        let rows = Arc::new(rows);
        let plans = rows.iter().map(|r| collect::plan(r, projects)).collect();
        let db = Snapshot {
            schema: 1,
            captured_at: iso(now()),
            devices: rows.iter().map(Target::device).collect(),
            runs: vec![],
        };
        let scan: Scan = Arc::new(move |index, part| {
            let rows = rows.clone();
            Box::pin(async move { collect::sample(&rows[index], projects, part).await })
        });
        Self::with_scan(db, plans, scan)
    }
    pub(crate) fn with_scan(
        mut snapshot: Snapshot,
        plans: Vec<Vec<Part>>,
        scan: Scan,
    ) -> Result<Arc<Self>> {
        snapshot.normalize();
        snapshot.validate()?;
        let len = snapshot.devices.len();
        ensure!(len == plans.len());
        let checks = snapshot
            .devices
            .iter()
            .map(|d| Diagnostic {
                id: d.id.clone(),
                ..Default::default()
            })
            .collect();
        let active = plans.iter().map(|plan| vec![None; plan.len()]).collect();
        Ok(Arc::new(Self {
            plans,
            scan,
            state: Mutex::new(State {
                live: Live { snapshot, checks },
                active,
                last_version: vec![None; len],
            }),
        }))
    }
    pub fn read(&self) -> Live {
        let mut live = self.state.lock().unwrap().live.clone();
        live.expire(now());
        live
    }
    // Browsers immediately get progress. The CLI can wait on the same jobs.
    // Dropping a browser connection does not cancel the shared probes.
    pub fn start(self: &Arc<Self>, target: Option<&str>) -> Option<Vec<Waiter>> {
        self.start_parts(target, None)
    }
    pub fn start_parts(
        self: &Arc<Self>,
        target: Option<&str>,
        only: Option<Part>,
    ) -> Option<Vec<Waiter>> {
        if only.is_some() && target.is_none() {
            return None;
        }
        let mut state = self.state.lock().unwrap();
        let mut waits = Vec::new();
        for (index, plan) in self.plans.iter().enumerate() {
            if target.is_some_and(|id| id != state.live.checks[index].id) {
                continue;
            }
            if only.is_some_and(|part| !plan.contains(&part)) {
                continue;
            }
            // A new connectivity check need not wait for a slow activity query.
            // Share only the probes that are still in flight.
            if state.live.checks[index].pending.is_empty() {
                state.live.checks[index].failed = false;
            }
            for (slot, &part) in plan.iter().enumerate() {
                if only.is_some_and(|p| p != part) {
                    continue;
                }
                if let Some(waiter) = &state.active[index][slot] {
                    waits.push(waiter.clone());
                    continue;
                }
                if part == Part::Version
                    && state.last_version[index].is_some_and(|at| {
                        let ttl = if state.live.checks[index].version_failed {
                            60
                        } else {
                            1800
                        };
                        at.elapsed().as_secs() < ttl
                    })
                {
                    continue;
                }
                let (tx, rx) = watch::channel(None);
                state.active[index][slot] = Some(rx.clone());
                waits.push(rx);
                state.live.checks[index].pending.push(part);
                let this = self.clone();
                tokio::spawn(async move {
                    let started = Instant::now();
                    let update = (this.scan)(index, part).await;
                    let elapsed = started.elapsed().as_millis() as u64;
                    let mut s = this.state.lock().unwrap();
                    let ok = s.live.apply(index, update, elapsed).is_ok();
                    let info = &mut s.live.checks[index];
                    info.failed |= !ok;
                    info.pending.retain(|p| *p != part);
                    if part == Part::Version {
                        s.last_version[index] = Some(Instant::now());
                    }
                    s.active[index][slot] = None;
                    tx.send_replace(Some(ok));
                });
            }
        }
        (!waits.is_empty()).then_some(waits)
    }
    pub async fn wait(waits: Vec<Waiter>) -> Result<()> {
        for mut wait in waits {
            ensure!(*wait.wait_for(Option::is_some).await? == Some(true));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{config::parse, model::TTL};
    use std::{
        sync::atomic::{AtomicU32, Ordering},
        time::Duration,
    };
    use tokio::sync::Notify;

    fn example() -> Snapshot {
        let targets = parse(
            br#"[
            {"id":"one","profile":"hermes","alias":"demo-one","name":"One","observe":true},
            {"id":"two","profile":"homeassistant","address":"10.0.0.42","name":"Two"}
        ]"#,
        )
        .unwrap();
        Snapshot {
            schema: 1,
            captured_at: iso(now()),
            devices: targets.iter().map(Target::device).collect(),
            runs: vec![],
        }
    }
    fn web() -> Update {
        Update::Check {
            link: "reachable",
            check: "ha_web",
            sessions: None,
            error: None,
        }
    }
    #[tokio::test]
    async fn publishes_checks_before_slow_activity_and_only_refreshes_selected_device() {
        let block = Arc::new(Notify::new());
        let gate = block.clone();
        let calls = Arc::new(AtomicU32::new(0));
        let checks = calls.clone();
        let scan: Scan = Arc::new(move |i, p| {
            let gate = gate.clone();
            let checks = checks.clone();
            Box::pin(async move {
                match (i, p) {
                    (0, Part::Check) => Update::Check {
                        link: "reachable",
                        check: "process",
                        sessions: Some(checks.fetch_add(1, Ordering::Relaxed) + 1),
                        error: None,
                    },
                    (0, Part::Activity) => {
                        gate.notified().await;
                        Update::Activity(None)
                    }
                    (1, Part::Check) => web(),
                    _ => panic!("unexpected probe"),
                }
            })
        });
        let scans = Refresh::with_scan(
            example(),
            vec![vec![Part::Check, Part::Activity], vec![Part::Check]],
            scan,
        )
        .unwrap();
        let all = scans.start(None).unwrap();
        tokio::time::timeout(Duration::from_secs(2), async {
            Refresh::wait(scans.start(Some("two")).unwrap())
                .await
                .unwrap();
            let mid = scans.read();
            assert_eq!(mid.checks[0].pending, [Part::Activity]);
            assert_eq!(mid.snapshot.devices[0].check, "process");
            assert_eq!(mid.snapshot.devices[1].check, "ha_web");
            assert!(mid.checks[1].pending.is_empty());
            let before = mid.checks[0].checked_at.clone();
            let single = scans.start(Some("two")).unwrap();
            assert_eq!(single.len(), 1);
            Refresh::wait(single).await.unwrap();
            assert_eq!(scans.read().checks[0].checked_at, before);
            let repeated = scans.start(Some("one")).unwrap();
            block.notify_one();
            Refresh::wait(repeated).await.unwrap();
            Refresh::wait(all).await.unwrap();
            let after = scans.read();
            assert_eq!(after.snapshot.devices[0].sessions, Some(2));
            assert!(after.checks[0].activity_ms.is_some());
            assert!(after.checks.iter().all(|c| c.pending.is_empty()));
            assert_eq!(after.snapshot.devices[1].check, "ha_web");
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn versions_are_cached_while_each_check_is_fresh() {
        let counter = Arc::new(AtomicU32::new(0));
        let counts = counter.clone();
        let scan: Scan = Arc::new(move |_, part| {
            let counts = counts.clone();
            Box::pin(async move {
                match part {
                    Part::Check => Update::Check {
                        link: "reachable",
                        check: "process",
                        sessions: Some(counts.fetch_add(1, Ordering::Relaxed) + 1),
                        error: None,
                    },
                    Part::Version => Update::Version(Some("2.3.4".into())),
                    _ => panic!("unexpected"),
                }
            })
        });
        let scans = Refresh::with_scan(
            example(),
            vec![vec![Part::Check, Part::Version], vec![Part::Check]],
            scan,
        )
        .unwrap();
        let first = scans.start(Some("one")).unwrap();
        assert_eq!(first.len(), 2);
        Refresh::wait(first).await.unwrap();
        let second = scans.start(Some("one")).unwrap();
        assert_eq!(second.len(), 1);
        Refresh::wait(second).await.unwrap();
        let live = scans.read();
        assert_eq!(
            live.snapshot.devices[0]
                .node
                .as_ref()
                .unwrap()
                .version
                .as_deref(),
            Some("2.3.4")
        );
        assert_eq!(counter.load(Ordering::Relaxed), 2);
    }
    #[test]
    fn failure_preserves_last_success_and_partial_refresh_cannot_renew_others() {
        let scans = Refresh::with_scan(
            example(),
            vec![vec![], vec![]],
            Arc::new(|_, _| unreachable!()),
        )
        .unwrap();
        let mut live = scans.read();
        live.apply(1, web(), 7).unwrap();
        let success = live.checks[1].last_success_at.clone();
        assert!(success.is_some());
        live.apply(
            1,
            Update::Check {
                link: "unknown",
                check: "unknown",
                sessions: None,
                error: Some("timeout"),
            },
            4000,
        )
        .unwrap();
        assert_eq!(live.checks[1].last_success_at, success);
        assert_eq!(live.checks[1].error, Some("timeout"));
        assert_eq!(live.snapshot.devices[1].link, "unknown");
        live.apply(
            0,
            Update::Check {
                link: "reachable",
                check: "process",
                sessions: Some(1),
                error: None,
            },
            1,
        )
        .unwrap();
        live.checks[0].checked_at = Some(iso(now() - TTL - 1));
        live.apply(1, web(), 4).unwrap();
        live.expire(now());
        assert_eq!(live.checks[1].error, None);
        assert_eq!(live.checks[1].check_ms, Some(4));
        assert_eq!(live.snapshot.devices[1].check, "ha_web");
        assert_eq!(live.snapshot.devices[0].check, "unknown");
        assert_eq!(live.snapshot.devices[0].sessions, None);
        live.snapshot.validate().unwrap();
    }
}
