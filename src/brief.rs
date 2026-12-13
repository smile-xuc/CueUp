use crate::model::{Snapshot, TTL, old, stamp};
use chrono::DateTime;
use serde_json::{Value, json};

/// Produce the same metadata-only brief as the browser. Never include job titles,
/// raw evidence, SSH targets or message bodies.
pub fn overview(db: &Snapshot, clock: i64) -> Value {
    let expired = clock
        - DateTime::parse_from_rfc3339(&db.captured_at)
            .unwrap()
            .timestamp_millis()
        > TTL;
    let mut schedules = json!({"sources":0,"missing":0,"total":0,"enabled":0,"errors":0,"paused":0,"complete":0,"running":0});
    let mut bump = |key: &str| {
        schedules[key] = json!(schedules[key].as_u64().unwrap() + 1);
    };
    let mut devices = vec![];
    let mut sessions: Option<u64> = None;
    let mut missing = 0;
    let mut limited = false;
    for d in &db.devices {
        let mut device = json!({"id":d.id,"runtime":d.runtime,"check":d.check,"link":d.link});
        if let Some(node) = &d.node {
            device["node"] = json!(node);
        }
        if expired {
            device["check"] = json!("unknown");
            device["link"] = json!("unknown");
        }
        if let Some(a) = &d.activity {
            if let Some(a) = a.as_ref().filter(|a| !a.stale) {
                limited |= a.limited;
                if !expired {
                    *sessions.get_or_insert(0) +=
                        a.groups.iter().map(|g| g.count as u64).sum::<u64>();
                    if let Some(last) = a.groups.iter().min_by(|a, b| {
                        stamp(&b.last_at)
                            .unwrap()
                            .cmp(&stamp(&a.last_at).unwrap())
                            .then_with(|| a.channel.cmp(&b.channel))
                    }) {
                        device["lastAt"] = json!(last.last_at);
                        device["channel"] = json!(last.channel);
                        device["signal"] = json!(last.signal);
                    }
                }
            }
            if expired || a.as_ref().is_none_or(|a| a.stale) {
                missing += 1;
            }
        }
        devices.push(device);
        for g in &d.schedules {
            bump("sources");
            if g.stale || old(&g.as_of, clock) {
                bump("missing");
                continue;
            }
            for j in g.jobs.iter().flatten() {
                bump("total");
                match j.mode.as_str() {
                    "enabled" => {
                        bump("enabled");
                        match j.result.as_str() {
                            "running" => bump("running"),
                            "error" => bump("errors"),
                            _ => (),
                        }
                    }
                    "complete" | "paused" => bump(&j.mode),
                    _ => (),
                }
            }
        }
    }
    let mut tasks = vec![];
    let mut pending = 0;
    let mut projects: Vec<Value> = vec![];
    let mut incidents = vec![];
    for r in &db.runs {
        if r.source != "monitor" {
            if matches!(r.state.as_str(), "waiting" | "review" | "unknown") {
                pending += 1;
            }
            if tasks.len() < 5 {
                tasks.push(json!({"id":&r.id[..r.id.len().min(10)],"device":r.device,"project":r.project,"state":r.state}));
            }
            continue;
        }
        let name = r.project.as_ref().unwrap();
        let i=projects.iter().position(|p|p["project"]==*name).unwrap_or_else(||{
            projects.push(json!({"project":name,"total":0,"fresh":0,"missing":0,"calls":0,"failed":0,"latest":null}));
            projects.len()-1
        });
        let p = &mut projects[i];
        if let Some(Some(m)) = &r.metrics
            && !expired
            && r.state != "stale"
            && !old(&m.as_of, clock)
        {
            for lane in m.lanes.iter().flatten().filter(|l| l.failed > 0) {
                let failure = lane.events.iter().find(|e| e.state == "failed");
                incidents.push(json!({"device":r.device,"project":name,"lane":lane.code,"failed":lane.failed,"recovered":lane.recovered(),"latestFailure":failure}));
            }
            for (key, value) in [
                ("total", m.total),
                ("fresh", m.fresh),
                ("calls", m.calls24h),
                ("failed", m.failed24h),
            ] {
                p[key] = json!(p[key].as_u64().unwrap() + value as u64);
            }
            if let Some(t) = &m.last_input_at
                && p["latest"]
                    .as_str()
                    .is_none_or(|last| stamp(t).unwrap() > stamp(last).unwrap())
            {
                p["latest"] = json!(t);
            }
        } else {
            p["missing"] = json!(p["missing"].as_u64().unwrap() + 1);
        }
    }
    let reached = (!expired).then(|| db.devices.iter().filter(|d| d.link != "unknown").count());
    json!({"capturedAt":db.captured_at,"expired":expired,"schedules":schedules,
      "reached":reached,"sessions":sessions,"limited":limited,"missing":missing,
      "devices":devices,"projects":projects,"incidents":incidents,"pending":pending,"tasks":tasks})
}
