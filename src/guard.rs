//! Local arbitration applies only to work admitted through CueUp. A timeout cannot
//! prove that a remote operation stopped. Unknown outcomes require independent evidence.
pub(crate) mod recovery;
use crate::{
    config::{self, Target},
    model::{id, now},
    sessions::identifier,
    store,
};
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::BTreeMap, future::Future, time::Duration};
const LEDGER: &str = "operations.json";
const TTL: i64 = 60_000;
#[derive(Default, Serialize, Deserialize, Debug, Clone)]
#[serde(default, deny_unknown_fields, rename_all = "camelCase")]
pub struct Budget {
    pub host: Option<String>,
    pub slots: Option<u16>,
    pub memory_mib: Option<u64>,
    pub allow: Vec<String>,
    pub local_models: bool,
}
#[derive(Default, Serialize, Deserialize, Debug)]
#[serde(default, deny_unknown_fields)]
pub struct Policy {
    pub workers: BTreeMap<String, Budget>,
    pub writers: BTreeMap<String, String>,
}
impl Policy {
    pub fn get() -> Result<Self> {
        let p: Self = store::read("policy.json")?;
        for (k, w) in &p.workers {
            ensure!(
                id(k)
                    && w.host.as_deref().is_none_or(id)
                    && w.slots.is_none_or(|n| (1..=64).contains(&n))
                    && w.memory_mib.is_none_or(|n| (128..=1 << 30).contains(&n))
            );
            ensure!(w.allow.iter().all(|s| matches!(
                s.as_str(),
                "build" | "vm" | "desktop" | "device" | "inference"
            )));
            if let Some(h) = &w.host {
                ensure!(
                    p.workers.get(h).is_none_or(|root| root.host.is_none())
                        && w.slots.is_none()
                        && w.memory_mib.is_none()
                );
            }
        }
        ensure!(p.writers.iter().all(|(k, v)| id(k) && id(v)));
        Ok(p)
    }
    pub fn host<'a>(&'a self, device: &'a str) -> &'a str {
        self.workers
            .get(device)
            .and_then(|w| w.host.as_deref())
            .unwrap_or(device)
    }
    pub fn allowed(&self, device: &str, kind: &str) -> bool {
        if kind == "agent" {
            return true;
        }
        if let Some(scope) = kind.strip_prefix("write-") {
            return id(scope) && self.writers.get(scope).is_some_and(|w| w == device);
        }
        self.workers
            .get(device)
            .is_some_and(|w| w.allow.iter().any(|k| k == kind))
    }
}
#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct Request {
    pub device: String,
    pub resource: String,
    pub action: String,
    pub memory: u64,
}
impl Request {
    pub fn new(device: &str, resource: &str, action: &str, memory: u64) -> Self {
        Self {
            device: device.into(),
            resource: resource.into(),
            action: action.into(),
            memory,
        }
    }
}
#[derive(Serialize, Deserialize, Debug)]
struct Entry {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    watch: Option<recovery::Watch>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    released_by: Option<recovery::Evidence>,
    #[serde(default)]
    exclusive: bool,
    request: Request,
    generation: u64,
    host: String,
    expires: i64,
    phase: String,
}
#[derive(Serialize, Deserialize, Debug)]
struct Event {
    at: i64,
    generation: u64,
    phase: String,
}
#[derive(Default, Serialize, Deserialize, Debug)]
pub struct Ledger {
    generation: u64,
    entries: BTreeMap<String, Entry>,
    events: Vec<Event>,
}
#[derive(Clone, Debug)]
pub struct Lease {
    action: String,
    generation: u64,
}
impl Ledger {
    fn record(&mut self, n: u64, phase: &str, time: i64) {
        self.events.push(Event {
            at: time,
            generation: n,
            phase: phase.into(),
        });
    }
    fn pending(&self) -> impl Iterator<Item = &Entry> {
        self.entries
            .values()
            .filter(|e| matches!(e.phase.as_str(), "held" | "unknown" | "review"))
    }
    pub(crate) fn idle_host(&self, policy: &Policy, device: &str) -> bool {
        let host = policy.host(device);
        !self
            .pending()
            .any(|e| e.host == host || policy.host(&e.request.device) == host)
    }
    pub fn capacity(&self, policy: &Policy, device: &str, kind: &str, memory: u64) -> Result<()> {
        let id = uuid::Uuid::new_v4().simple().to_string();
        self.check(policy, &Request::new(device, kind, &id, memory))
    }
    pub fn check(&self, policy: &Policy, req: &Request) -> Result<()> {
        ensure!(
            id(&req.device)
                && identifier(&req.action)
                && req.memory <= 1 << 30
                && policy.allowed(&req.device, &req.resource),
            "policy"
        );
        ensure!(!self.entries.contains_key(&req.action), "duplicate");
        let host = policy.host(&req.device);
        let budget = policy.workers.get(host);
        let mut slots = 0u16;
        let mut memory = req.memory;
        for e in self.pending() {
            let r = &e.request;
            ensure!(
                !req.resource.starts_with("write-") || req.resource != r.resource,
                "writer"
            );
            if e.host != host && policy.host(&r.device) != host {
                continue;
            }
            ensure!(
                !e.exclusive && r.resource != "device" && req.resource != "device",
                "device"
            );
            slots += 1;
            memory = memory.checked_add(r.memory).context("capacity")?;
            ensure!(
                r.resource != "desktop" || req.resource != "desktop",
                "desktop"
            );
            let heavy = |k: &str| matches!(k, "build" | "vm" | "inference");
            ensure!(!heavy(&r.resource) || !heavy(&req.resource), "heavy");
        }
        ensure!(slots < budget.and_then(|b| b.slots).unwrap_or(8), "slots");
        if let Some(limit) = budget.and_then(|b| b.memory_mib) {
            ensure!(req.memory > 0 && memory <= limit, "memory");
        }
        Ok(())
    }
    fn reserve(&mut self, policy: &Policy, requests: &[Request], time: i64) -> Result<Vec<Lease>> {
        ensure!(!requests.is_empty() && requests.len() <= 8);
        let mut grants = vec![];
        for r in requests {
            self.check(policy, r)?;
            self.generation = self.generation.checked_add(1).context("sequence")?;
            let n = self.generation;
            self.entries.insert(
                r.action.clone(),
                Entry {
                    watch: None,
                    released_by: None,
                    exclusive: false,
                    request: r.clone(),
                    host: policy.host(&r.device).into(),
                    generation: n,
                    phase: "held".into(),
                    expires: time + TTL,
                },
            );
            self.record(n, "held", time);
            grants.push(Lease {
                action: r.action.clone(),
                generation: n,
            });
        }
        Ok(grants)
    }
    fn transition(&mut self, lease: &Lease, phase: &str, time: i64) -> Result<()> {
        let row = self.entries.get_mut(&lease.action).context("missing")?;
        ensure!(row.generation == lease.generation);
        if matches!(phase, "verified" | "stopped") {
            ensure!(
                matches!(row.phase.as_str(), "unknown" | "review")
                    || (row.phase == "held" && time >= row.expires)
            );
        } else {
            ensure!(
                row.phase == "held"
                    && row.expires > time
                    && matches!(phase, "renew" | "unknown" | "reply" | "review")
            );
            if phase == "renew" {
                row.expires = time + TTL;
                return Ok(());
            }
        }
        row.phase = phase.into();
        self.record(lease.generation, phase, time);
        Ok(())
    }
    pub fn summary(&self, time: i64) -> Value {
        let mut items: Vec<_> = self.entries.values().collect();
        let pending = |e: &&Entry| matches!(e.phase.as_str(), "held" | "unknown" | "review");
        let latest: BTreeMap<_, _> = self
            .events
            .iter()
            .map(|event| (event.generation, event.at))
            .collect();
        // A recently released old turn should appear alongside today's activity.
        items.sort_by_cached_key(|e| {
            std::cmp::Reverse((latest.get(&e.generation).copied(), e.generation))
        });
        let log = items
            .iter()
            .copied()
            .filter(pending)
            .chain(items.iter().copied().filter(|e| !pending(e)).take(12))
            .map(|e| {
                let state = if e.phase == "held" && e.expires <= time {
                    "expired"
                } else {
                    &e.phase
                };
                let resource = if e.request.resource.starts_with("write-") {
                    "write"
                } else {
                    &e.request.resource
                };
                let mut row=json!({"id":e.generation, "device":e.request.device, "resource":resource,
                    "state":state,"at":latest.get(&e.generation)});
                if let Some(proof)=e.released_by {
                    row["releasedBy"]=json!(proof);
                } else if e.watch.is_some() && matches!(state,"unknown"|"expired") {
                    row["recoverable"]=json!(true);
                }
                row
            })
            .collect::<Vec<_>>();
        json!(log)
    }
}
pub fn status() -> Result<Ledger> {
    store::read(LEDGER)
}
pub fn inspect(args: &[&str]) -> Result<Value> {
    match args {
        [] => {
            let l = status()?;
            Ok(json!({"items":l.summary(now()),"events":l.events}))
        }
        ["resolve", n, s, "--confirm"] if matches!(*s, "verified" | "stopped") => {
            let n = n.parse::<u64>()?;
            store::edit(LEDGER, |l: &mut Ledger| {
                let action = l
                    .entries
                    .iter()
                    .find(|(_, r)| r.generation == n)
                    .context("unknown")?
                    .0
                    .clone();
                l.transition(
                    &Lease {
                        action,
                        generation: n,
                    },
                    s,
                    now(),
                )?;
                Ok(json!({"id":n,"state":s}))
            })
        }
        _ => bail!("arguments"),
    }
}
// A cooperative turn also excludes ordinary CueUp dispatch on the same host.
// This internal admission path cannot be selected with --resource.
pub(crate) fn autonomous(device: &str, action: &str, watch: recovery::Watch) -> Result<Lease> {
    let policy = Policy::get()?;
    store::edit(LEDGER, |l: &mut Ledger| {
        ensure!(l.idle_host(&policy, device), "host busy");
        let lease = l
            .reserve(
                &policy,
                &[Request::new(device, "agent", action, 512)],
                now(),
            )?
            .remove(0);
        let entry = l.entries.get_mut(action).context("missing lease")?;
        entry.exclusive = true;
        entry.watch = Some(watch);
        Ok(lease)
    })
}
pub async fn acquire(requests: &[Request]) -> Result<Vec<Lease>> {
    let rows = config::load()?;
    // Protected machine work gets a new capacity reading before admission.
    // Never hold a ledger lock across a network operation.
    for r in requests {
        if !matches!(r.resource.as_str(), "build" | "vm" | "desktop" | "device") {
            continue;
        }
        let worker = rows
            .iter()
            .find(|d| {
                d.id == r.device
                    && d.agent()
                    && d.dispatch == Some(true)
                    && d.capabilities == Some(true)
            })
            .context("hardware checks required")?;
        ensure!(Policy::get()?.allowed(&r.device, &r.resource));
        let sample = crate::equipment::probe(worker).await?;
        ensure!(
            sample.fresh(now())
                && sample.cpu.is_some_and(|v| v < 80)
                && sample
                    .available
                    .is_some_and(|m| m >= r.memory.saturating_add(512))
                && sample.ac != Some(false)
                && sample.disk.is_some_and(|v| v >= 2048)
        );
        if r.resource == "desktop" {
            ensure!(sample.idle == Some(true));
        }
    }
    store::edit(LEDGER, |l: &mut Ledger| {
        let policy = Policy::get()?;
        ensure!(requests.iter().all(|r| rows.iter().any(|d| d.id == r.device
            && if r.resource == "inference" {
                crate::inference::enabled(d, &policy)
            } else {
                d.agent() && d.dispatch == Some(true)
            })));
        l.reserve(&policy, requests, now())
    })
}
impl Lease {
    fn change(&self, phase: &str) -> Result<()> {
        store::edit(LEDGER, |l: &mut Ledger| l.transition(self, phase, now()))
    }
    pub async fn run<T>(&self, write: bool, task: impl Future<Output = Result<T>>) -> Result<T> {
        self.change("renew")?;
        tokio::pin!(task);
        let result = loop {
            tokio::select! {
            out=&mut task=>break out,
            _=tokio::time::sleep(Duration::from_secs(20))=>self.change("renew")?,
            }
        };
        self.change(if result.is_err() {
            "unknown"
        } else if write {
            "review"
        } else {
            "reply"
        })?;
        result
    }
}
// Paired options are extracted before the legacy command parser. A protected
// operation requires a stable caller-supplied action id, even for its preview.
#[derive(Default)]
pub struct Options<'a> {
    resource: Option<&'a str>,
    action: Option<&'a str>,
    memory: Option<u64>,
}
impl<'a> Options<'a> {
    pub fn parse(args: &[&'a str]) -> Result<(Self, Vec<&'a str>)> {
        let mut v = Self::default();
        let mut rest = vec![];
        let mut i = 0;
        while i < args.len() {
            match args[i] {
                "--resource" | "--action" | "--memory" => {
                    let arg = *args.get(i + 1).context("option")?;
                    match args[i] {
                        "--resource" => ensure!(
                            v.resource.replace(arg).is_none()
                                && arg != "agent"
                                && arg != "inference"
                                && id(arg)
                        ),
                        "--action" => ensure!(v.action.replace(arg).is_none() && identifier(arg)),
                        _ => {
                            ensure!(v.memory.replace(arg.parse()?).is_none() && v.memory != Some(0))
                        }
                    }
                    i += 2;
                }
                other => {
                    rest.push(other);
                    i += 1;
                }
            }
        }
        ensure!(v.resource.is_none() || v.action.is_some());
        Ok((v, rest))
    }
    pub fn request(&self, d: &Target, fallback: &str, count: usize) -> Result<Request> {
        ensure!(count == 1 || self.action.is_none());
        let default_memory = match self.resource {
            Some("build") => 4096,
            Some("vm") => 8192,
            Some("desktop") => 2048,
            _ => 256,
        };
        Ok(Request::new(
            &d.id,
            self.resource.unwrap_or("agent"),
            self.action.unwrap_or(fallback),
            self.memory.unwrap_or(default_memory),
        ))
    }
}
pub fn preview(requests: &[Request]) -> Result<Value> {
    let mut l = status()?;
    let p = Policy::get()?;
    let check = l.reserve(&p, requests, now());
    let available = check.is_ok();
    let reason = check.err().map(|e| match e.to_string().as_str() {
        "policy" => "未授权此设备使用这项资源",
        "duplicate" => "动作已登记，请先核对原记录",
        "writer" => "写入范围待核对",
        "device" => "整机独占与现有任务冲突",
        "desktop" => "桌面已占用",
        "heavy" => "同一宿主正在处理重任务",
        "memory" => "剩余内存预算不足",
        "slots" => "并发名额已满",
        _ => "无法确认资源",
    });
    Ok(
        json!({"available":available,"reason":reason,"resources":requests.iter().map(|r|&r.resource).collect::<Vec<_>>() }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::spaces;
    use uuid::Uuid;
    fn request(n: u32, d: &str, r: &str) -> Request {
        Request::new(d, r, &format!("{n:032x}"), 600)
    }
    fn policy() -> Policy {
        serde_json::from_str(r#"{"workers":{"lab":{"slots":3,"memoryMib":1400,"allow":["desktop","build"]},"guest":{"host":"lab","allow":["desktop","vm"]}},"writers":{"issues":"lab"}}"#).unwrap()
    }
    #[test]
    fn contention_respects_parent_budget_and_scope() {
        let mut l = Ledger::default();
        let p = policy();
        assert!(l.check(&p, &request(1, "guest", "write-issues")).is_err());
        l.reserve(&p, &[request(2, "lab", "build")], 0).unwrap();
        assert!(l.check(&p, &request(3, "guest", "vm")).is_err());
        l.reserve(&p, &[request(4, "guest", "desktop")], 1).unwrap();
        assert!(l.check(&p, &request(5, "lab", "desktop")).is_err());
        assert!(l.check(&p, &request(6, "lab", "agent")).is_err());
    }
    #[test]
    fn exclusive_host_blocks_guest_in_both_directions() {
        let mut p = policy();
        p.workers
            .get_mut("lab")
            .unwrap()
            .allow
            .push("device".into());
        let first = request(1, "lab", "device");
        let second = request(2, "guest", "agent");
        for (a, b) in [(&first, &second), (&second, &first)] {
            let mut log = Ledger::default();
            log.reserve(&p, std::slice::from_ref(a), 0).unwrap();
            assert!(log.check(&p, b).is_err());
            assert!(log.check(&p, &request(3, "independent", "agent")).is_ok());
        }
    }
    #[test]
    fn autonomous_turn_skips_busy_hosts_and_prevents_overlapping_direct_work() {
        let p = policy();
        let mut l = Ledger::default();
        let req = request(14, "guest", "agent");
        let lease = l
            .reserve(&p, std::slice::from_ref(&req), 1)
            .unwrap()
            .remove(0);
        assert!(!l.idle_host(&p, "lab"));
        assert!(l.idle_host(&p, "independent"));
        assert!(l.check(&p, &request(15, "lab", "agent")).is_ok());
        l.entries.get_mut(&req.action).unwrap().exclusive = true;
        assert!(l.check(&p, &request(15, "lab", "agent")).is_err());
        l.transition(&lease, "reply", 5).unwrap();
        assert!(l.idle_host(&p, "lab"));
    }
    #[test]
    fn stale_writer_cannot_reopen_or_release_after_recovery() {
        let mut l = Ledger::default();
        let p = policy();
        let a = request(1, "lab", "write-issues");
        let lease = l
            .reserve(&p, std::slice::from_ref(&a), 0)
            .unwrap()
            .remove(0);
        l.transition(&lease, "renew", 40_000).unwrap();
        assert!(l.transition(&lease, "stopped", 61_000).is_err());
        assert!(l.transition(&lease, "renew", 100_000).is_err());
        assert!(l.check(&p, &request(2, "lab", "write-issues")).is_err());
        l.transition(&lease, "verified", 100_001).unwrap();
        assert!(l.check(&p, &a).is_err());
        let b = l
            .reserve(&p, &[request(2, "lab", "write-issues")], 100_002)
            .unwrap()
            .remove(0);
        assert!(l.transition(&lease, "reply", 100_003).is_err());
        assert!(b.generation > lease.generation);
        l.transition(&b, "review", 100_004).unwrap();
        assert!(l.check(&p, &request(3, "lab", "write-issues")).is_err());
    }
    #[test]
    fn disk_lock_serializes_writers_and_rolls_back_entire_failed_batch() {
        let d = spaces::private(
            std::env::temp_dir().join(Uuid::new_v4().simple().to_string()),
            true,
        )
        .unwrap();
        let run = |list: &[Request]| {
            store::update(&d, LEDGER, |l: &mut Ledger| l.reserve(&policy(), list, 10))
        };
        assert!(run(&[request(1, "lab", "desktop"), request(2, "guest", "desktop")]).is_err());
        assert!(!d.join(LEDGER).exists());
        std::thread::scope(|s| {
            let jobs = (1..=8)
                .map(|i| s.spawn(move || run(&[request(i, "lab", "desktop")])))
                .collect::<Vec<_>>();
            assert_eq!(
                jobs.into_iter()
                    .map(|j| j.join().unwrap())
                    .filter(Result::is_ok)
                    .count(),
                1
            );
        });
        let saved: Ledger =
            serde_json::from_slice(&std::fs::read(d.join(LEDGER)).unwrap()).unwrap();
        assert_eq!(saved.entries.len(), 1);
        assert_eq!(saved.summary(TTL + 11)[0]["state"], "expired");
        std::fs::remove_dir_all(d).unwrap();
    }
}
