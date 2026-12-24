use super::*;
use model::{Snapshot, TTL};
use serde_json::{Value, json};

fn sample() -> Snapshot {
    serde_json::from_str(include_str!("../examples/demo.json")).unwrap()
}
#[test]
fn snapshot_report_and_brief_agree() {
    let db = sample();
    db.validate().unwrap();
    let now = chrono::DateTime::parse_from_rfc3339(&db.captured_at)
        .unwrap()
        .timestamp_millis();
    let info = brief::overview(&db, now);
    assert_eq!(info["reached"], 4);
    assert_eq!(info["sessions"], 22);
    assert_eq!(info["pending"], 3);
    assert_eq!(
        info["schedules"],
        json!({"sources":4,"missing":0,"total":9,"enabled":7,"paused":1,"complete":1,"running":0,"errors":1})
    );
    assert_eq!(info["projects"][0]["calls"], 36);
    assert!(!info.to_string().contains("evidence"));
    let old = brief::overview(&db, now + TTL + 1);
    assert_eq!(old["schedules"]["missing"], 4);
    assert_eq!(old["projects"][0]["total"], 0);
    assert_eq!(old["sessions"], Value::Null);
    let html = report::offline(None).unwrap();
    let seed = html
        .split("id=\"data\" type=\"application/json\">")
        .nth(1)
        .unwrap()
        .split("</script>")
        .next()
        .unwrap();
    let seed: Value = serde_json::from_str(seed).unwrap();
    assert_eq!(seed["snapshot"], serde_json::to_value(db).unwrap());
    assert_eq!(seed["live"], false);
    assert_eq!(seed["example"], true);
    assert_eq!(seed["demoBoard"]["threads"].as_array().unwrap().len(), 4);
    let fixture = seed["demoBoard"]["threads"][0]["title"].as_str().unwrap();
    for page in [
        report::offline(Some(include_bytes!("../examples/demo.json"))).unwrap(),
        report::page(&sample(), true, false, false),
    ] {
        assert!(!page.contains(fixture));
    }
}
#[test]
fn imported_reports_and_probes_are_closed_schemas() {
    for (path, field, value) in [
        ("/devices/0", "alias", json!("alias")),
        ("/devices/1/activity/groups/0", "content", json!("private")),
        ("/devices/1/schedules/0/jobs/0", "prompt", json!("private")),
        (
            "/devices/1/schedules/0/jobs/0",
            "title",
            json!("https://example.org"),
        ),
        ("/devices/1/schedules/0/jobs/0", "rate", json!("arbitrary")),
        ("/devices/1", "name", json!("</script>")),
        ("/devices/1", "id", json!("studio")),
        ("/runs/0", "device", json!("missing")),
        ("/runs/5/metrics/buckets/0", "calls", json!(300)),
    ] {
        let mut db = serde_json::to_value(sample()).unwrap();
        db.pointer_mut(path).unwrap()[field] = value;
        assert!(
            report::offline(Some(db.to_string().as_bytes())).is_err(),
            "{path}/{field}"
        );
    }
}
#[test]
fn stale_is_distinct_from_empty_or_opted_out() {
    let before = sample();
    let mut latest = before.clone();
    latest.devices[1].activity = Some(None);
    latest.devices[1].schedules[0].jobs = None;
    latest.devices[1].schedules[0].stale = true;
    latest.devices[0].schedules.clear();
    latest.runs[5].metrics = Some(None);
    latest.runs[5].state = "unknown".into();
    latest.reconcile(&before);
    assert!(
        latest.devices[1]
            .activity
            .as_ref()
            .unwrap()
            .as_ref()
            .unwrap()
            .stale
    );
    assert_eq!(
        latest.devices[1].schedules[0].jobs.as_ref().unwrap().len(),
        4
    );
    assert!(latest.devices[0].schedules.is_empty());
    assert_eq!(latest.runs[5].state, "stale");
    latest.validate().unwrap();
    let mut empty = before.clone();
    empty.devices[1].schedules[0].jobs = Some(vec![]);
    empty.reconcile(&latest);
    assert!(
        empty.devices[1].schedules[0]
            .jobs
            .as_ref()
            .unwrap()
            .is_empty()
    );
}
#[test]
fn config_is_strict_and_does_not_include_aliases_in_snapshots() {
    let valid = json!({"id":"lab","name":"Lab","alias":"lab-private","profile":"hermes","schedules":true,"launchAgents":{"org.example.index":"Index"}});
    let rows = config::parse(json!([valid]).to_string().as_bytes()).unwrap();
    let public = serde_json::to_string(&rows[0].device()).unwrap();
    assert!(!public.contains("lab-private") && !public.contains("org.example"));
    for (k, v) in [
        ("alias", json!("-oOption")),
        ("alias", json!("foo;echo")),
        ("observe", json!(null)),
        ("command", json!("unsafe")),
        ("profile", json!("linux")),
        ("launchAgents", json!({"org.example;test":"Index"})),
    ] {
        let mut row = valid.clone();
        row[k] = v;
        assert!(config::parse(json!([row]).to_string().as_bytes()).is_err());
    }
}
#[tokio::test]
async fn process_output_is_bounded() {
    use tokio::process::Command;
    let cmd = || Command::new("/bin/cat");
    assert_eq!(process::run(cmd(), b"abc", 1, 3).await.unwrap(), b"abc");
    assert!(process::run(cmd(), b"abcd", 1, 3).await.is_err());
}

#[test]
fn home_assistant_is_private_and_has_no_worker_capabilities() {
    let item = json!({"id":"home","name":"House","profile":"homeassistant","address":"10.0.0.42"});
    let parse = |v: Value| config::parse(json!([v]).to_string().as_bytes());
    let row = parse(item.clone()).unwrap().remove(0);
    assert!(!row.agent());
    let mut service = row.device();
    assert!(service.activity.is_none() && service.schedules.is_empty());
    service.check = "ha_web".into();
    service.link = "reachable".into();
    let mut db = sample();
    db.devices.push(service);
    db.validate().unwrap();
    let page = report::page(&db, true, false, false);
    assert!(page.contains("ha_web") && !page.contains("10.0.0.42"));
    db.devices.last_mut().unwrap().link = "unknown".into();
    assert!(db.validate().is_err());
    for (key, value) in [
        ("alias", json!("fake")),
        ("schedules", json!(true)),
        ("observe", json!(true)),
        ("dispatch", json!(true)),
        ("launchAgents", json!({"test":"x"})),
        ("address", json!(null)),
        ("address", json!("127.0.0.1")),
        ("address", json!("169.254.1.2")),
        ("address", json!("203.0.113.2")),
        ("address", json!("http://10.0.0.1/")),
        ("address", json!("10.0.0.1:8080")),
        ("profile", json!("local")),
    ] {
        let mut bad = item.clone();
        bad[key] = value;
        assert!(parse(bad).is_err(), "{key}");
    }
}

#[test]
fn observed_success_survives_a_new_attempt_but_not_a_renamed_or_ambiguous_job() {
    let mut db = sample();
    let time = model::now();
    let at = model::iso(time - 10_000);
    let mut job = model::Job::unknown("Example");
    job.result = "ok".into();
    job.last_at = Some(at.clone());
    db.devices[0].schedules = vec![model::Group::observed("codex", Some(vec![job]))];
    for result in ["running", "error"] {
        let mut next = db.clone();
        let jobs = next.devices[0].schedules[0].jobs.as_mut().unwrap();
        jobs[0].result = result.into();
        jobs[0].last_at = Some(model::iso(time));
        next.reconcile(&db);
        next.validate().unwrap();
        let recorded = next.devices[0].schedules[0].jobs.as_ref().unwrap()[0].success();
        assert_eq!(recorded, Some(at.as_str()));
    }
    for duplicate in [true, false] {
        let mut next = db.clone();
        let jobs = next.devices[0].schedules[0].jobs.as_mut().unwrap();
        jobs[0].result = "error".into();
        if duplicate {
            jobs.push(jobs[0].clone());
        } else {
            jobs[0].title = "Renamed".into();
        }
        next.reconcile(&db);
        assert!(
            next.devices[0].schedules[0]
                .jobs
                .as_ref()
                .unwrap()
                .iter()
                .all(|j| j.success().is_none())
        );
    }
}

#[test]
fn only_same_lane_success_after_all_failure_ends_proves_recovery() {
    let mut data = serde_json::to_value(sample()).unwrap();
    let m = &mut data["runs"].as_array_mut().unwrap().last_mut().unwrap()["metrics"];
    m["fresh"] = json!(2);
    m["lanes"][0]["lastInputAt"] = json!("2026-12-12T01:22:00Z");
    let state = |m: &Value| serde_json::from_value::<model::Metrics>(m.clone())?.state();
    assert_eq!(state(m).unwrap(), "errors");
    let good = m["lanes"][1]["events"][0].clone();
    m["lanes"][0]["events"]
        .as_array_mut()
        .unwrap()
        .insert(0, good);
    assert_eq!(state(m).unwrap(), "recovered");
    for label in ["ready", "rejected"] {
        m["lanes"][0]["events"][0]["state"] = json!(label);
        assert_eq!(state(m).unwrap(), "errors");
    }
    m["lanes"][0]["events"][0]["state"] = json!("ok");
    m["lanes"][0]["events"][1]["finishedAt"] = json!("2026-12-12T01:23:00Z");
    assert_eq!(state(m).unwrap(), "errors");
    m["lanes"][0]["events"][1]["finishedAt"] = Value::Null;
    assert_eq!(state(m).unwrap(), "errors");
    m["lanes"][0]["events"][1]["reason"] = json!("free text");
    assert!(state(m).is_err());
    m["lanes"][0]["events"].as_array_mut().unwrap().pop();
    assert_eq!(state(m).unwrap(), "errors");
    m["lanes"][1]["code"] = json!("B1");
    assert!(state(m).is_err());
}

#[test]
fn diagnostic_brief_omits_expired_lanes() {
    let db = sample();
    let now = model::stamp(&db.runs[5].metrics.as_ref().unwrap().as_ref().unwrap().as_of).unwrap();
    let overview = brief::overview(&db, now);
    assert_eq!(overview["incidents"][0]["lane"], "B1");
    assert_eq!(
        overview["incidents"][0]["latestFailure"]["reason"],
        "timeout"
    );
    assert_eq!(overview["incidents"][0]["recovered"], false);
    assert_eq!(brief::overview(&db, now + TTL + 1)["incidents"], json!([]));
}

#[test]
fn reject_bot_configuration_that_changes_trust_or_breaks_identity() {
    let value = serde_json::to_value(sample()).unwrap();
    for (path, invalid) in [
        ("/devices/1/bots/0/engine", json!("claude")),
        ("/devices/1/bots/1/id", json!("main")),
        ("/devices/1/bots/1/avatar", json!(10)),
        ("/devices/1/bots/1/role", json!("https://example.invalid")),
        ("/runs/0/bot", json!("bad key")),
    ] {
        let mut next = value.clone();
        *next.pointer_mut(path).unwrap() = invalid;
        let db: Snapshot = serde_json::from_value(next).unwrap();
        assert!(db.validate().is_err());
    }
    let mut next = value;
    next["devices"][1]["bots"][0]["command"] = json!("untrusted");
    assert!(serde_json::from_value::<Snapshot>(next).is_err());
}
