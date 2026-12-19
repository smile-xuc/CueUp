//! Explicitly authorized loopback model service on a remote worker. Never infer
//! locality from an address, from a GPU or from the name of a model.
use crate::{
    config::{self, Profile, Target},
    guard::{self, Policy, Request},
    model::{self, Compute, now},
    process, store,
};
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, io::IsTerminal};
const SCRIPT: &[u8] = include_bytes!("probes/models.py");
const FILE: &str = "assessments.json";
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Model {
    pub name: String,
    pub digest: String,
    pub loaded: bool,
    pub vram: u64,
    pub context: u64,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Score {
    quality: u64,
    latency_ms: u64,
    peak_mib: u64,
    context: u64,
    samples: u64,
    // Optional paired estimates in the same currency (minor units per 1000 comparable jobs).
    #[serde(default)]
    local_cost: Option<u64>,
    #[serde(default)]
    cloud_cost: Option<u64>,
    #[serde(default)]
    at: i64,
}
impl Score {
    fn costs_valid(&self) -> bool {
        matches!(
            (self.local_cost, self.cloud_cost),
            (None, None) | (Some(0..=1_000_000_000), Some(0..=1_000_000_000))
        )
    }
}
type Scores = BTreeMap<String, Score>;
fn key(r: &Target, m: &Model, task: &str) -> String {
    use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
    URL_SAFE_NO_PAD.encode(Sha256::digest(
        serde_json::to_vec(&(&r.id, &r.alias, r.profile, &m.name, &m.digest, task)).unwrap(),
    ))
}
pub fn enabled(r: &Target, p: &Policy) -> bool {
    ((r.agent() && r.dispatch == Some(true) && r.compute == Some(Compute::Lan))
        || (r.profile == Profile::Linux && r.lan_inference && r.linked.is_none()))
        && r.capabilities == Some(true)
        && p.workers.get(&r.id).is_some_and(|w| w.local_models)
        && p.allowed(&r.id, "inference")
}
fn py(r: &Target) -> &'static str {
    if r.profile == Profile::OpenClaw {
        "python"
    } else {
        "python3"
    }
}
pub async fn sample(r: &Target) -> Result<Vec<Model>> {
    ensure!(enabled(r, &Policy::get()?));
    let bytes = process::ssh(r, &format!("{} -I -B -", py(r)), SCRIPT, 10, 65536).await?;
    let list: Vec<Model> = serde_json::from_slice(&bytes)?;
    ensure!(
        list.len() <= 64
            && list.iter().all(|x| model::safe_title(&x.name)
                && x.name.len() <= 64
                && x.name
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b".-_:".contains(&c))
                && !x.name.to_lowercase().contains("cloud")
                && x.digest.len() == 64
                && x.digest.bytes().all(|c| c.is_ascii_hexdigit())
                && x.vram < 1 << 30
                && x.context < 1 << 30)
    );
    Ok(list)
}
fn reason(m: &Model, s: Option<&Score>, need: u64, free: Option<u64>, time: i64) -> &'static str {
    if !m.loaded {
        return "unloaded";
    }
    if m.context < need {
        return "context";
    }
    let Some(s) = s else { return "untested" };
    if !(0..=30 * 86_400_000).contains(&time.saturating_sub(s.at))
        || s.samples < 3
        || s.context < need
    {
        return "untested";
    }
    if s.quality < 80 {
        return "quality";
    }
    if !free.is_some_and(|f| f >= s.peak_mib.saturating_add(512)) {
        return "memory";
    }
    "ready"
}
fn qualify(
    m: &Model,
    s: Option<&Score>,
    need: u64,
    eq: &crate::equipment::Equipment,
    time: i64,
) -> &'static str {
    let state = reason(m, s, need, eq.available, time);
    if state != "ready" {
        return state;
    }
    if !eq.fresh(time) || eq.cpu.is_none_or(|n| n >= 80) || eq.ac == Some(false) {
        return "busy";
    }
    state
}
pub fn rankings(
    r: &Target,
    list: &[Model],
    eq: &crate::equipment::Equipment,
    time: i64,
    p: &Policy,
    ledger: &guard::Ledger,
) -> Result<Vec<Value>> {
    ensure!(enabled(r, p));
    let scores: Scores = store::read(FILE)?;
    let mut out = vec![];
    for m in list {
        for task in ["summary", "code", "long"] {
            let need = if task == "long" { 16384 } else { 4096 };
            let score = scores.get(&key(r, m, task));
            let mut state = qualify(m, score, need, eq, time);
            if state == "ready"
                && let Some(s) = score
                && ledger.capacity(p, &r.id, "inference", s.peak_mib).is_err()
            {
                state = "busy"
            }
            out.push(json!({"device":r.id,"task":task,"model":m.name,"version":&m.digest[..10],"state":state,"vram":m.vram,"context":m.context,"score":score}));
        }
    }
    Ok(out)
}
pub async fn execute(args: &[&str]) -> Result<Value> {
    let [mode, device, name, task, tail @ ..] = args else {
        bail!("args")
    };
    ensure!(matches!(*task, "summary" | "code" | "long"));
    let rows = config::load()?;
    let r = rows.iter().find(|r| r.id == *device).context("device")?;
    let list = sample(r).await?;
    let m = list
        .iter()
        .find(|m| m.name == *name)
        .context("unknown model")?;
    let k = key(r, m, task);
    if *mode == "assess" {
        ensure!(tail == ["--confirm"] && !std::io::stdin().is_terminal());
        let mut score: Score = serde_json::from_slice(&crate::input(512)?)?;
        ensure!(
            m.loaded
                && score.costs_valid()
                && (1..=100).contains(&score.quality)
                && (1..=3600000).contains(&score.latency_ms)
                && (1..=1048576).contains(&score.peak_mib)
                && (1..=10000).contains(&score.samples)
                && (512..=m.context).contains(&score.context)
        );
        score.at = now();
        store::edit(FILE, |s: &mut Scores| {
            s.insert(k, score);
            Ok(())
        })?;
        return Ok(json!({"recorded":true,"version":&m.digest[..10]}));
    }
    let ["--action", action, options @ ..] = tail else {
        bail!("action")
    };
    ensure!(crate::sessions::identifier(action));
    let equipment = crate::equipment::probe(r).await?;
    let scores: Scores = store::read(FILE)?;
    let score = scores.get(&k);
    let need = if *task == "long" { 16384 } else { 4096 };
    let mut state = qualify(m, score, need, &equipment, now());
    if state == "ready"
        && let Some(s) = score
        && guard::status()?
            .check(
                &Policy::get()?,
                &Request::new(device, "inference", action, s.peak_mib),
            )
            .is_err()
    {
        state = "busy"
    }
    if options.is_empty() {
        return Ok(
            json!({"preview":true,"state":state,"score":score,"fallback":false,"version":m.digest,"device":device,"model":name,"task":task}),
        );
    }
    ensure!(
        options == ["--version", m.digest.as_str(), "--confirm"]
            && state == "ready"
            && !std::io::stdin().is_terminal()
    );
    let prompt = String::from_utf8(crate::input(need - 640)?)?;
    ensure!(!prompt.trim().is_empty() && !prompt.contains('\0'));
    let req = Request::new(
        device,
        "inference",
        action,
        score.context("assessment")?.peak_mib,
    );
    let lease = guard::acquire(&[req]).await?.remove(0);
    let mut data = SCRIPT.to_vec();
    data.extend(serde_json::to_vec(
        &json!({"name":m.name,"digest":m.digest,"context":need,"prompt":prompt}),
    )?);
    let command = format!(
        "{} -I -B -c \"import sys;exec(sys.stdin.buffer.read({}))\" infer",
        py(r),
        SCRIPT.len()
    );
    lease
        .run(false, async {
            let raw = process::ssh(r, &command, &data, 145, 1048576).await?;
            let result: Value = serde_json::from_slice(&raw)?;
            let reply = result["reply"]
                .as_str()
                .filter(|x| !x.trim().is_empty())
                .context("empty")?;
            Ok(json!({
                "reply":reply, "model":m.name, "device":device,
                "latencyMs":result["duration"].as_u64(), "tokens":result["tokens"].as_u64()
            }))
        })
        .await
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn linux_model_permission_does_not_enable_assistant_access() {
        let mut rows = config::parse(br#"[{"id":"lab","profile":"linux","alias":"lab","name":"Lab","capabilities":true,"lanInference":true}]"#).unwrap();
        let row = &mut rows[0];
        let policy = serde_json::from_str(
            r#"{"workers":{"lab":{"localModels":true,"allow":["inference"]}}}"#,
        )
        .unwrap();
        assert!(!enabled(row, &Policy::default()));
        assert!(enabled(row, &policy));
        assert!(!row.agent());
        assert_eq!(row.dispatch, None);
        row.lan_inference = false;
        assert!(!enabled(row, &policy));
    }
    #[test]
    fn selection_requires_qualified_fresh_samples_and_capacity() {
        let m = Model {
            name: "sample".into(),
            digest: "a".repeat(64),
            loaded: true,
            context: 4096,
            vram: 0,
        };
        let mut s = Score {
            quality: 87,
            samples: 3,
            context: 4096,
            peak_mib: 600,
            latency_ms: 50,
            local_cost: None,
            cloud_cost: None,
            at: 1,
        };
        assert_eq!(reason(&m, None, 4096, None, 9), "untested");
        assert_eq!(reason(&m, Some(&s), 8192, None, 9), "context");
        assert_eq!(reason(&m, Some(&s), 4096, Some(850), 9), "memory");
        assert_eq!(reason(&m, Some(&s), 4096, Some(2500), 9), "ready");
        s.local_cost = Some(0);
        assert!(!s.costs_valid());
        s.cloud_cost = Some(35);
        assert!(s.costs_valid());
        let mut eq = crate::equipment::Equipment {
            cpu: Some(83),
            available: Some(2500),
            ..Default::default()
        };
        assert_eq!(qualify(&m, Some(&s), 4096, &eq, 9), "busy");
        eq.cpu = Some(12);
        assert_eq!(qualify(&m, Some(&s), 4096, &eq, 9), "ready");
        s.quality = 41;
        assert_eq!(reason(&m, Some(&s), 4096, Some(2500), 9), "quality");
        assert_eq!(
            reason(&m, Some(&s), 4096, Some(2500), 3_000_000_001),
            "untested"
        );
    }
}
