//! Suggestions are based on the manager's current snapshot. This module cannot start work.
use crate::{
    config::{Plugin, Target},
    model::{Compute, Device, Job, Role, Snapshot, now, old, stamp},
};
use anyhow::{Result, bail, ensure};
use chrono::{DateTime, Local};
use serde::Serialize;
use serde_json::{Value, json};

fn current_jobs(d: &Device, clock: i64) -> impl Iterator<Item = &Job> {
    d.schedules
        .iter()
        .filter(move |g| !g.stale && !old(&g.as_of, clock))
        .flat_map(|g| g.jobs.iter().flatten())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Candidate {
    pub id: String,
    pub runtime: String,
    pub compute: Compute,
    pub running: usize,
    pub waiting: usize,
    pub due_soon: usize,
    pub partial: bool,
}

pub fn candidates(db: &Snapshot, clock: i64) -> Vec<Candidate> {
    if old(&db.captured_at, clock) {
        return vec![];
    }
    let mut rows: Vec<_> = db
        .devices
        .iter()
        .filter_map(|d| {
            let node = d.node.as_ref()?;
            if node.role != Role::Worker
                || d.link != "reachable"
                || !matches!(
                    (d.runtime.as_str(), d.check.as_str()),
                    ("Hermes", "process") | ("OpenClaw", "listener")
                )
            {
                return None;
            }
            let runs = || {
                db.runs
                    .iter()
                    .filter(|r| r.device == d.id && r.source != "monitor")
            };
            let scheduled = current_jobs(d, clock)
                .filter(|j| j.result == "running")
                .count();
            let activity = d
                .activity
                .as_ref()
                .and_then(Option::as_ref)
                .filter(|a| !a.stale && !old(&a.as_of, clock));
            let signal = activity.is_some_and(|a| {
                a.groups
                    .iter()
                    .any(|g| g.signal == "running" && !old(&g.last_at, clock))
            });
            let running = (scheduled + runs().filter(|r| r.state == "running").count())
                .max(usize::from(signal));
            let waiting = runs().filter(|r| r.state == "waiting").count();
            let due_soon = current_jobs(d, clock)
                .filter(|j| {
                    j.mode == "enabled"
                        && j.next_at
                            .as_deref()
                            .and_then(|at| stamp(at).ok())
                            .is_some_and(|t| t > clock && t - clock <= 900_000)
                })
                .count();
            let partial = d.schedules.is_empty()
                || d.schedules.iter().any(|g| g.stale || old(&g.as_of, clock))
                || activity.is_none_or(|a| a.limited);
            Some(Candidate {
                id: d.id.clone(),
                runtime: d.runtime.clone(),
                compute: node.compute,
                running,
                waiting,
                due_soon,
                partial,
            })
        })
        .collect();
    // Rank by evidence of load. Missing observations are not proof of idleness.
    rows.sort_by_key(|c| {
        (
            c.running + c.waiting,
            c.partial,
            c.due_soon,
            c.compute != Compute::Lan,
        )
    });
    rows
}

/// Preserve the legacy shortlist for inspection. If the manager is configured
/// for hardware checks, only fresh, policy-eligible devices may be suggested.
pub async fn route(args: &[&str]) -> Result<Value> {
    let rows = crate::config::load()?;
    let mut live = crate::http::read_api("live").await?;
    let mut db: Snapshot = serde_json::from_value(live["snapshot"].take())?;
    db.validate()?;
    db.normalize();
    let mut result = preview(&db, &rows, args)?;
    if rows
        .iter()
        .any(|r| r.agent() && r.dispatch == Some(true) && r.capabilities == Some(true))
    {
        let choices = &live["guide"]["choices"]["agent"];
        let candidates = result["candidates"].as_array().unwrap();
        let selected = choices
            .as_array()
            .and_then(|items| {
                items.iter().find(|item| {
                    item["decision"] == "suggest"
                        && item["at"]
                            .as_i64()
                            .is_some_and(|t| (0..=60_000).contains(&now().saturating_sub(t)))
                        && candidates.iter().any(|c| c["id"] == item["device"])
                })
            })
            .map(|item| item["device"].clone());
        result["suggested"] = json!(selected);
        result["assessment"] = choices.clone();
    }
    Ok(result)
}

pub fn preview(db: &Snapshot, rows: &[Target], args: &[&str]) -> Result<Value> {
    let mut compute = None;
    let mut runtime = None;
    for pair in args.chunks(2) {
        match pair {
            ["--compute", "lan" | "cloud"] if compute.is_none() => {
                compute = Some(if pair[1] == "lan" {
                    Compute::Lan
                } else {
                    Compute::Cloud
                })
            }
            ["--runtime", "hermes" | "openclaw"] if runtime.is_none() => runtime = Some(pair[1]),
            _ => bail!("route"),
        }
    }
    let choices: Vec<_> = candidates(db, now())
        .into_iter()
        .filter(|c| {
            compute.is_none_or(|kind| c.compute == kind)
                && runtime.is_none_or(|name| c.runtime.eq_ignore_ascii_case(name))
                && rows.iter().any(|r| {
                    r.id == c.id
                        && r.agent()
                        && r.dispatch == Some(true)
                        && r.device().runtime == c.runtime
                        && r.compute.unwrap_or_default() == c.compute
                })
        })
        .collect();
    Ok(json!({"preview":true,"candidates":choices,"suggested":choices.first().map(|c|&c.id)}))
}

/// The only optional local workload is a built-in, on-demand summary over cached data.
/// No external programs, remote requests, timer, file output, or automatically loaded plugins.
pub fn daily_summary(db: &Snapshot, rows: &[Target], clock: i64) -> Result<Value> {
    ensure!(
        rows.iter().any(
            |r| r.profile == crate::Profile::Local && r.plugins.contains(&Plugin::DailySummary)
        )
    );
    let day =
        |ms| DateTime::from_timestamp_millis(ms).map(|t| t.with_timezone(&Local).date_naive());
    let today = day(clock);
    ensure!(today.is_some() && !old(&db.captured_at, clock));
    let devices:Vec<_>=db.devices.iter().map(|d|{
        let mut success=0;
        let mut running=0;
        let mut next=None;
        for job in current_jobs(d,clock){
            if job.result=="running"{running+=1;}
            if job.success().and_then(|at|stamp(at).ok()).is_some_and(|at|at<=clock && day(at)==today){success+=1;}
            if let Some(at)=job.next_at.as_deref().and_then(|at|stamp(at).ok())
                && at>clock && next.is_none_or(|prev|at<prev){next=Some(at);}
        }
        let available=d.schedules.iter().any(|g|!g.stale && !old(&g.as_of,clock));
        json!({"id":d.id,"successfulSchedules":available.then_some(success),"runningSchedules":available.then_some(running),"nextAt":next.map(crate::model::iso)})
    }).collect();
    Ok(json!({"date":today.unwrap().to_string(),"devices":devices}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{config::parse, model::iso};
    fn setup() -> (Vec<Target>, Snapshot) {
        let rows=parse(br#"[
        {"id":"desk","profile":"local","name":"Desk"},
        {"id":"one","profile":"hermes","alias":"demo-a","name":"A","dispatch":true,"compute":"lan"},
        {"id":"two","profile":"openclaw","alias":"demo-b","name":"B","dispatch":true,"compute":"cloud"},
        {"id":"guest","profile":"hermes","alias":"demo-c","name":"C"}
        ]"#).unwrap();
        let mut db = Snapshot {
            schema: 1,
            devices: rows.iter().map(Target::device).collect(),
            runs: vec![],
            captured_at: iso(now()),
        };
        for (d, (link, check)) in db.devices.iter_mut().zip([
            ("local", "cli"),
            ("reachable", "process"),
            ("reachable", "listener"),
            ("reachable", "process"),
        ]) {
            d.link = link.into();
            d.check = check.into();
        }
        (rows, db)
    }
    #[test]
    fn suggestions_are_scoped_and_never_fall_back_to_local_or_cloud() {
        let (mut rows, mut db) = setup();
        assert_eq!(
            preview(&db, &rows, &[]).unwrap()["candidates"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
        let lan = &["--compute", "lan"];
        assert_eq!(preview(&db, &rows, lan).unwrap()["suggested"], "one");
        assert_eq!(
            preview(&db, &rows, &["--runtime", "openclaw"]).unwrap()["suggested"],
            "two"
        );
        assert!(preview(&db,&rows,&["--compute","lan","--runtime","openclaw"]).unwrap()["suggested"].is_null());
        assert!(preview(&db, &rows, &["--send"]).is_err());
        db.devices[1].check = "unknown".into();
        assert!(preview(&db, &rows, lan).unwrap()["suggested"].is_null());
        db.devices[1].check = "process".into();
        rows[1].dispatch = Some(false);
        assert!(preview(&db, &rows, lan).unwrap()["suggested"].is_null());
        assert!(candidates(&db, now() + 301000).is_empty());
    }
    #[test]
    fn workload_moves_busy_nodes_down_and_summary_excludes_stale_groups() {
        let (mut rows, mut db) = setup();
        let mut job = Job::unknown("Synthetic example");
        job.mode = "enabled".into();
        job.result = "running".into();
        db.devices[1].schedules = vec![crate::model::Group::observed("hermes", Some(vec![job]))];
        assert_eq!(candidates(&db, now())[0].id, "two");
        rows[0].plugins.push(Plugin::DailySummary);
        let summary = daily_summary(&db, &rows, now()).unwrap();
        assert_eq!(summary["devices"][1]["runningSchedules"], 1);
        assert!(!summary.to_string().contains("Synthetic example"));
        let group = &mut db.devices[1].schedules[0];
        let item = &mut group.jobs.as_mut().unwrap()[0];
        item.result = "ok".into();
        item.last_at = Some(iso(now()));
        assert_eq!(
            daily_summary(&db, &rows, now()).unwrap()["devices"][1]["successfulSchedules"],
            1
        );
        db.devices[1].schedules[0].stale = true;
        assert!(
            daily_summary(&db, &rows, now()).unwrap()["devices"][1]["successfulSchedules"]
                .is_null()
        );
    }

    #[test]
    fn local_plugin_must_be_explicit_and_cannot_be_a_command() {
        let (mut rows, db) = setup();
        assert!(daily_summary(&db, &rows, now()).is_err());
        rows[0].plugins.push(Plugin::DailySummary);
        assert!(daily_summary(&db, &rows, now()).is_ok());
        assert!(
            parse(br#"[{"profile":"local","id":"a","name":"x","plugins":["custom"]}]"#).is_err()
        );
        assert!(parse(br#"[{"profile":"local","id":"a","name":"x","compute":"lan"}]"#).is_err());
        assert!(parse(br#"[{"profile":"hermes","alias":"demo","id":"a","name":"x","plugins":["daily-summary"]}]"#).is_err());
    }
}
