//! Read-only suggestions. The job, the host and inference are separate decisions.
use crate::{
    config,
    guard::{self, Ledger, Policy},
    model::{Role, now},
    refresh::{Diagnostic, Live},
    routing,
};
use anyhow::{Context, Result};
use serde_json::{Value, json};
use std::collections::BTreeMap;
fn evaluate(
    kind: &str,
    d: &Diagnostic,
    load: &routing::Candidate,
    policy: &Policy,
    ledger: &Ledger,
    time: i64,
) -> (&'static str, &'static str, usize) {
    let (os, resource, minimum, tools): (&str, &str, u64, &[&str]) = match kind {
        "mac" => ("macOS", "build", 4096, &["cargo", "rustc", "git"]),
        "linux" => ("Linux", "build", 2048, &["git", "node"]),
        "windows" => ("Windows", "desktop", 2048, &[]),
        "browser" => ("", "desktop", 2048, &[]),
        "build" => ("", "build", 4096, &["cargo", "rustc", "git"]),
        "review" => ("", "agent", 1024, &["git"]),
        "research" => ("", "agent", 1024, &["python3"]),
        "diagnose" => ("", "agent", 512, &[]),
        "vm" => ("", "vm", 8192, &[]),
        _ => ("", "agent", 256, &[]),
    };
    let Some(e) = &d.equipment else {
        return ("verify", "equipment", 0);
    };
    if !os.is_empty() && e.os != os {
        return ("blocked", "os", 0);
    }
    if !e.fresh(time) || d.equipment_failed || !d.pending.is_empty() {
        return ("verify", "stale", 0);
    }
    if e.memory.is_some_and(|n| n < minimum + 512) {
        return ("blocked", "size", 0);
    }
    if tools.iter().any(|t| !e.has(t)) {
        return ("verify", "tools", 0);
    }
    if matches!(kind, "windows" | "browser")
        && !["edge", "chrome", "firefox", "chromium"]
            .iter()
            .any(|t| e.has(t))
    {
        return ("verify", "browser", 0);
    }
    if !policy.allowed(&d.id, resource) {
        return ("verify", "scope", 0);
    }
    if ledger.capacity(policy, &d.id, resource, minimum).is_err() {
        return ("wait", "reservation", 0);
    }
    if e.ac == Some(false) && resource != "agent" {
        return ("wait", "power", 0);
    }
    if e.available.is_none() || e.cpu.is_none() {
        return ("verify", "load", 0);
    }
    if e.available.unwrap_or(0) < minimum + 512 || e.cpu >= Some(80) {
        return ("wait", "pressure", 0);
    }
    if resource != "agent" && e.disk.is_none_or(|n| n < 2048) {
        return ("verify", "disk", 0);
    }
    if resource == "desktop" && e.idle != Some(true) {
        return ("verify", "desktop", 0);
    }
    if resource != "agent" && (load.running > 0 || load.due_soon > 0) {
        return ("wait", "plans", 0);
    }
    let score = load.running.saturating_add(load.waiting).min(100) * 100
        + load.due_soon.min(50) * 6
        + usize::from(load.partial) * 10
        + usize::from(e.cpu.unwrap_or(100)) / 10
        + usize::from(e.idle == Some(false)) * 25
        + usize::from(e.ac == Some(false)) * 25;
    ("suggest", "match", score)
}
pub fn build(live: &Live, loads: &[routing::Candidate]) -> Result<Value> {
    let time = now();
    let p = Policy::get()?;
    let ledger = guard::status()?;
    let mut choices = BTreeMap::new();
    for kind in [
        "agent", "mac", "linux", "windows", "vm", "browser", "build", "review", "research",
        "diagnose",
    ] {
        let mut options = vec![];
        for (d, info) in live.snapshot.devices.iter().zip(&live.checks) {
            let (decision, reason, rank) = match d.node.as_ref().map(|n| n.role) {
                Some(Role::Worker) => match loads.iter().find(|l| l.id == d.id) {
                    Some(load) if !info.pending.contains(&crate::collect::Part::Check) => {
                        evaluate(kind, info, load, &p, &ledger, time)
                    }
                    _ => ("verify", "offline", 0),
                },
                Some(Role::Coordinator) => ("blocked", "manager", 0),
                Some(Role::Service) => ("blocked", "service", 0),
                _ => ("blocked", "observer", 0),
            };
            let order = match decision {
                "suggest" => 0,
                "wait" => 1,
                "verify" => 2,
                _ => 3,
            };
            options.push(((order,rank),json!({"device":d.id,"decision":decision,"reason":reason,"at":info.equipment.as_ref().map(|e|e.at)})));
        }
        options.sort_by_key(|(score, _)| *score);
        choices.insert(
            kind,
            options.into_iter().map(|(_, v)| v).collect::<Vec<_>>(),
        );
    }
    let mut models = vec![];
    if live.checks.iter().any(|d| d.models.is_some()) {
        let rows = config::load()?;
        for info in &live.checks {
            if let (Some(list), Some(eq), Some(row)) = (
                &info.models,
                &info.equipment,
                rows.iter().find(|d| d.id == info.id),
            ) && info.pending.is_empty()
                && eq.fresh(time)
                && !info.equipment_failed
                && (row.lan_inference || loads.iter().any(|l| l.id == info.id))
                && !info.models_failed
                && (0..=60_000).contains(&time.saturating_sub(info.models_at))
                && crate::inference::enabled(row, &p)
            {
                models.extend(crate::inference::rankings(
                    row, list, eq, time, &p, &ledger,
                )?)
            }
        }
        models.sort_by_key(|r| {
            (
                r["state"] != "ready",
                r["score"]["latencyMs"].as_u64().unwrap_or(u64::MAX),
            )
        });
    }
    let mut resources = BTreeMap::new();
    for d in &live.snapshot.devices {
        if !d.node.as_ref().is_some_and(|n| n.role == Role::Worker) {
            continue;
        }
        let mut kinds = vec![];
        if let Some(w) = p.workers.get(&d.id) {
            for k in &w.allow {
                if k != "inference" {
                    kinds.push(k.clone())
                }
            }
        }
        for (scope, owner) in &p.writers {
            if owner == &d.id && scope.len() <= 24 && crate::model::safe_title(scope) {
                kinds.push(format!("write-{scope}"))
            }
        }
        resources.insert(&d.id, kinds);
    }
    let balance = crate::balance::plan(live, &choices, loads, time);
    Ok(
        json!({"preview":true,"choices":choices,"resources":resources,"models":models,
        "operations":ledger.summary(time),"balance":balance}),
    )
}
pub async fn advise(args: &[&str]) -> Result<Value> {
    let data = crate::http::read_api("live").await?;
    let report = data
        .get("guide")
        .filter(|x| x.is_object())
        .context("guide unavailable")?;
    match args {
        [] => Ok(report.clone()),
        ["balance"] => report
            .get("balance")
            .cloned()
            .context("balance unavailable"),
        ["balance", "caches"] => Ok(crate::balance::caches().await),
        ["devices"] => {
            let checks = data["checks"].as_array().context("devices")?;
            Ok(Value::Array(
                checks
                    .iter()
                    .map(|d| {
                        json!({
                            "id":d["id"], "equipment":d["equipment"], "failed":d["equipmentFailed"],
                            "pending":d["pending"]
                        })
                    })
                    .collect(),
            ))
        }
        ["models"] => Ok(json!({"preview":true,"models":report["models"],"fallback":false})),
        [kind] if report["choices"].get(kind).is_some() => {
            Ok(json!({"preview":true,"choices":report["choices"][kind]}))
        }
        _ => anyhow::bail!("invalid kind"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{equipment::Equipment, model::Compute};
    #[test]
    fn real_constraints_take_precedence_over_a_light_queue() {
        let mut d = Diagnostic {
            id: "lab".into(),
            ..Default::default()
        };
        let mut load = routing::Candidate {
            id: "lab".into(),
            runtime: "Hermes".into(),
            compute: Compute::Unknown,
            running: 0,
            waiting: 0,
            due_soon: 0,
            partial: false,
        };
        let ledger = Ledger::default();
        let mut policy = Policy::default();
        let check = |k: &str, d: &Diagnostic, l: &routing::Candidate, p: &Policy| {
            evaluate(k, d, l, p, &ledger, 70_000).1
        };
        assert_eq!(check("agent", &d, &load, &policy), "equipment");
        d.equipment = Some(Equipment {
            os: "macOS".into(),
            ac: Some(true),
            memory: Some(16384),
            available: Some(9000),
            disk: Some(8000),
            cpu: Some(5),
            ..Default::default()
        });
        assert_eq!(check("agent", &d, &load, &policy), "stale");
        d.equipment.as_mut().unwrap().at = 69_999;
        assert_eq!(check("agent", &d, &load, &policy), "match");
        assert_eq!(check("windows", &d, &load, &policy), "os");
        assert_eq!(check("mac", &d, &load, &policy), "tools");
        d.equipment.as_mut().unwrap().tools = vec!["git".into(), "cargo".into(), "rustc".into()];
        assert_eq!(check("diagnose", &d, &load, &policy), "match");
        assert_eq!(check("browser", &d, &load, &policy), "browser");
        assert_eq!(check("review", &d, &load, &policy), "match");
        assert_eq!(check("build", &d, &load, &policy), "scope");
        assert_eq!(check("research", &d, &load, &policy), "tools");
        assert_eq!(check("mac", &d, &load, &policy), "scope");
        policy.workers.entry("lab".into()).or_default().allow = vec!["build".into()];
        assert_eq!(check("mac", &d, &load, &policy), "match");
        load.due_soon = 1;
        assert_eq!(check("mac", &d, &load, &policy), "plans");
        d.equipment.as_mut().unwrap().available = Some(512);
        assert_eq!(check("mac", &d, &load, &policy), "pressure");
        d.equipment.as_mut().unwrap().ac = Some(false);
        assert_eq!(check("mac", &d, &load, &policy), "power");
        d.equipment_failed = true;
        assert_eq!(check("agent", &d, &load, &policy), "stale");
    }
}
