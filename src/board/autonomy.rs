//! Finite, explicitly enrolled cooperation. Only the in-process scanner can
//! construct a Signal. No text from an HTTP request, title or reply is executable.
pub(crate) mod conversation;
mod evidence;
mod explore;
mod recovery;
mod repair;
pub(crate) mod research;
use super::*;
use crate::{
    config::{Profile, Target},
    guard,
    model::{Snapshot, now, stamp},
    process::ssh,
    refresh::{Live, Refresh},
};
use anyhow::Context;
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, sync::Arc, time::Duration};

pub(super) const STATE: &str = "cooperation.json";
const WINDOW: i64 = 86_400_000;
const PERIOD: u64 = 300;
fn hash(text: &str) -> String {
    Uuid::from_slice(&Sha256::digest(text)[..16])
        .unwrap()
        .simple()
        .to_string()
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
struct State {
    enabled: bool,
    // A previous grant only covered metered diagnostics.
    unmetered: bool,
    repair: bool,
    conversation: i64,
    projects: BTreeMap<String, ProjectGate>,
    policies: BTreeMap<String, repair::Policy>,
    fixes: BTreeMap<String, repair::Outcome>,
    grant: String,
    workers: BTreeMap<String, String>,
    replies: BTreeMap<String, i64>,
    turns: Vec<i64>,
    last: i64,
    fault: bool,
}
fn identity(r: &Target) -> Result<String> {
    ensure!(matches!(r.profile, Profile::Linux) || r.agent() && r.dispatch == Some(true));
    let alias = r.alias.as_ref().context("not paired")?;
    let mut identity = format!("{}:{:?}:{}", r.id, r.profile, alias);
    if let Some(fingerprint) = &r.linked {
        identity.push(':');
        identity.push_str(fingerprint);
    }
    Ok(hash(&identity))
}
#[derive(Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct ProjectGate {
    paused: bool,
    generation: u64,
}
impl State {
    fn project_epoch(&self, project: &str) -> Option<u64> {
        match self.projects.get(project) {
            Some(g) => (!g.paused).then_some(g.generation),
            None => Some(0),
        }
    }
    fn gate(&mut self, project: &str, pause: bool) -> Result<()> {
        let gate = self.projects.entry(project.into()).or_default();
        ensure!(gate.paused != pause, "unchanged");
        if pause {
            gate.generation = gate.generation.checked_add(1).context("generation")?;
        }
        gate.paused = pause;
        Ok(())
    }

    fn matches(&self, r: &Target) -> bool {
        self.enabled
            && self.unmetered
            && self
                .workers
                .get(&r.id)
                .is_some_and(|v| identity(r).as_ref().ok() == Some(v))
    }
    fn requests(&self, time: i64) -> usize {
        self.turns
            .iter()
            .filter(|&&at| at > time - WINDOW && at <= time)
            .count()
    }
}
pub(crate) fn configure(opts: &[&str]) -> Result<Value> {
    match opts {
        ["status"] => {}
        [mode @ ("pause" | "resume"), project, "--confirm"] => {
            ensure!(summary(project) && journal::allowed(project));
            store::edit(STATE, |p: &mut State| {
                if *mode == "pause" {
                    ensure!(
                        read()?
                            .iter()
                            .any(|t| !t.personal() && t.project == *project),
                        "unknown project"
                    );
                }
                p.gate(project, *mode == "pause")
            })?;
        }
        ["conversation", "on", "--confirm"] => {
            let rows = config::load()?;
            store::edit(STATE, |p: &mut State| {
                ensure!(
                    p.enabled
                        && p.unmetered
                        && !p.grant.is_empty()
                        && p.workers.len() >= 2
                        && rows.iter().filter(|r| p.matches(r)).count() == p.workers.len()
                );
                if p.conversation == 0 {
                    p.conversation = now();
                }
                Ok(())
            })?;
        }
        ["conversation", "off"] => store::edit(STATE, |p: &mut State| {
            p.conversation = 0;
            Ok(())
        })?,
        ["repair", "on", "--confirm"] => {
            let rows = config::load()?;
            store::edit(STATE, |p: &mut State| {
                ensure!(
                    p.enabled
                        && p.unmetered
                        && !p.grant.is_empty()
                        && p.workers.len() >= 2
                        && rows.iter().filter(|r| p.matches(r)).count() == p.workers.len()
                );
                p.repair = true;
                Ok(())
            })?;
        }
        ["repair", "off"] => store::edit(STATE, |p: &mut State| {
            p.repair = false;
            p.policies.clear();
            Ok(())
        })?,
        ["off"] => store::edit(STATE, |p: &mut State| {
            p.repair = false;
            p.policies.clear();
            p.enabled = false;
            p.conversation = 0;
            p.grant.clear();
            Ok(())
        })?,
        ["on", ids @ .., "--confirm"] => {
            ensure!((2..=12).contains(&ids.len()));
            let rows = config::load()?;
            let policy = guard::Policy::get()?;
            let mut workers = BTreeMap::new();
            let mut hosts = HashSet::new();
            let mut aliases = HashSet::new();
            for &id in ids {
                let row = rows.iter().find(|r| r.id == id).context("unknown worker")?;
                ensure!(
                    hosts.insert(policy.host(id))
                        && aliases.insert(row.alias.as_ref().context("alias")?)
                );
                workers.insert(id.into(), identity(row)?);
            }
            store::edit(STATE, |p: &mut State| {
                if p.workers != workers {
                    p.conversation = 0;
                    p.replies.clear();
                    p.fixes.clear();
                    p.policies.clear();
                    p.repair = false;
                }
                p.enabled = true;
                p.unmetered = true;
                p.last = 0;
                p.fault = false;
                p.grant = Uuid::new_v4().simple().to_string();
                p.workers = workers;
                Ok(())
            })?;
        }
        _ => bail!(
            "expected on <workers> --confirm, off, pause|resume <project> --confirm, repair|conversation on --confirm, repair|conversation off, or status"
        ),
    }
    Ok(status())
}
pub(super) fn status() -> Value {
    let Ok(p) = store::read::<State>(STATE) else {
        return json!({"enabled":false,"fault":true});
    };
    let rows = config::load().unwrap_or_default();
    let workers: Vec<_> = rows
        .iter()
        .filter(|r| p.matches(r))
        .map(|r| json!({"id":r.id,"repliedAt":p.replies.get(&r.id),"lastRepair":p.fixes.get(&r.id),"policyCase":p.policies.get(&r.id).map(|v|&v.key)}))
        .collect();
    let active = p.enabled && p.unmetered;
    let paused: Vec<_> = p
        .projects
        .iter()
        .filter(|(k, v)| v.paused && summary(k) && journal::allowed(k))
        .map(|(k, _)| k)
        .collect();
    json!({"enabled":active,"pausedProjects":paused,"repairEnabled":active && p.repair,"conversationEnabled":active && p.conversation>0,"renewalRequired":p.enabled && !p.unmetered,
        "fault":active && (p.fault || workers.len()!=p.workers.len()),"workers":workers,
        "last":p.last,"interval":PERIOD,"requests24h":p.requests(now())})
}
fn permitted(grant: &str, r: &Target) -> Result<()> {
    let p: State = store::read(STATE)?;
    ensure!(
        p.grant == grant
            && p.matches(r)
            && config::load()?.iter().any(|d| d.id == r.id && p.matches(d))
    );
    Ok(())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Fault {
    Schedule,
    Update,
    Timeout,
    Limit,
    Auth,
    AuthLocked,
    Network,
    Invalid,
    Unspecified,
    Service,
    Connection,
    Collector,
    Timing,
    Collision,
    Delivery,
}
impl Fault {
    fn label(self) -> &'static str {
        match self {
            Self::Schedule => "定时任务上次执行失败",
            Self::Update => "自动更新计划执行失败",
            Self::Timeout => "调用超时",
            Self::Limit => "请求受到限流",
            Self::Auth => "认证失败",
            Self::AuthLocked => "认证失败，当前账号也无权修改这项计划",
            Self::Network => "网络请求失败",
            Self::Invalid => "返回格式异常",
            Self::Unspecified => "调用失败，原因未记录",
            Self::Service => "家庭服务连接异常",
            Self::Connection => "设备连接异常",
            Self::Delivery => "投递失败",
            Self::Timing => "分路耗时对照",
            Self::Collision => "计划错峰模拟",
            Self::Collector => "采集器未能返回有效数据",
        }
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Stage {
    Working,
    Hold,
    Stopped,
    Tested,
    Recovered,
    Insight,
    Inconclusive,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Case {
    key: String,
    source: String,
    origin: String,
    failure_at: i64,
    fault: Fault,
    stage: Stage,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    patch: Option<Repair>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    assessment: Option<repair::Assessment>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    recovered_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    failure: Option<evidence::Failure>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    review: Option<Review>,
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Review {
    Confirmed,
    Objection,
    Insufficient,
}
impl Review {
    fn decide(proof: &Proof, answer: Action) -> Self {
        if matches!(proof, Proof::Blocked) {
            Self::Insufficient
        } else if answer == Action::Accept {
            Self::Confirmed
        } else {
            Self::Objection
        }
    }
}
impl Case {
    // Older cases only carry the display label and the stable source key.
    // Return a lane to the inbox only if both the task and the lane match.
    pub(super) fn lane<'a>(&self, task: &str, title: &'a str) -> Option<&'a str> {
        let (code, _) = title.split_once(" · ")?;
        (hash(&format!("{task}:{code}")) == self.source).then_some(code)
    }
    pub(super) fn recovery_time(&self) -> i64 {
        self.recovered_at.unwrap_or_default()
    }
    pub(super) fn artifact(&self) -> Option<String> {
        self.patch.as_ref().filter(|p| p.valid()).map(Repair::code)
    }
    pub(super) fn validate(&self, t: &Thread) -> Result<()> {
        ensure!(
            sessions::identifier(&self.key)
                && sessions::identifier(&self.source)
                && model::id(&self.origin)
        );
        ensure!(
            t.from != HUMAN
                && t.task.is_some()
                && t.from.ends_with(":main")
                && t.to.ends_with(":main")
        );
        if self.review.is_some() {
            ensure!(
                t.from != t.to
                    && t.events
                        .iter()
                        .any(|e| e.kind == Kind::Note && e.actor == t.from && e.receipt.is_some())
            );
        }
        if let Some(f) = &self.failure {
            ensure!(
                self.lane(t.task.as_deref().unwrap_or_default(), &t.title)
                    .is_some()
                    && f.valid(self)
            );
        }
        if let Some(a) = &self.assessment {
            ensure!(a.valid(self));
        }
        if let Some(a) = &self.patch {
            ensure!(
                a.valid() && matches!(self.stage, Stage::Tested | Stage::Hold | Stage::Recovered)
            )
        }
        Ok(())
    }
}
struct Signal {
    case: Case,
    title: String,
    task: String,
    project: String,
    // Deliberately only measurements. Do not send user-authored labels or raw errors.
    samples: Vec<(u32, bool)>,
    study: Option<explore::Study>,
    job_hash: Option<String>,
}
fn task_key(parts: &[&str]) -> String {
    let (mut a, mut b) = (2166136261u32, 5381u32);
    for n in json!(parts).to_string().encode_utf16().map(u32::from) {
        a = (a ^ n).wrapping_mul(16777619);
        b = b.wrapping_mul(33) ^ n;
    }
    format!("{a:08x}{b:08x}")
}
fn signal(
    device: &str,
    parts: &[&str],
    lane: &str,
    at: &str,
    fault: Fault,
    title: &str,
    project: &str,
) -> Signal {
    let task = task_key(parts);
    let source = hash(&format!("{task}:{lane}"));
    Signal {
        case: Case {
            key: hash(&format!("{source}:{at}")),
            source,
            origin: device.into(),
            failure_at: stamp(at).unwrap_or_default(),
            fault,
            stage: Stage::Working,
            patch: None,
            assessment: None,
            recovered_at: None,
            failure: None,
            review: None,
        },
        title: if summary(title) {
            title.into()
        } else {
            fault.label().into()
        },
        task,
        project: if summary(project) && journal::allowed(project) {
            project.into()
        } else {
            "自动巡检".into()
        },
        samples: vec![],
        study: None,
        job_hash: None,
    }
}
fn fresh(at: &str, time: i64) -> bool {
    stamp(at).is_ok_and(|n| (-30000..=model::TTL).contains(&(time - n)))
}
fn observations(db: &Snapshot, time: i64) -> Vec<Signal> {
    let mut found = vec![];
    for d in &db.devices {
        for group in &d.schedules {
            if group.stale || !fresh(&group.as_of, time) {
                continue;
            }
            let Some(jobs) = &group.jobs else { continue };
            for j in jobs {
                if j.mode != "enabled"
                    || j.result != "error"
                    || jobs.iter().filter(|v| v.title == j.title).count() != 1
                {
                    continue;
                }
                let Some(at) = j.last_at.as_deref() else {
                    continue;
                };
                if !stamp(at).is_ok_and(|n| (0..=WINDOW).contains(&(time - n))) {
                    continue;
                }
                let kind = if group.source == "hermes" && j.title == "hermes-auto-update" {
                    Fault::Update
                } else {
                    Fault::Schedule
                };
                let mut issue = signal(
                    &d.id,
                    &["job", &d.id, &group.source, &j.title],
                    "",
                    at,
                    kind,
                    &format!("{} · 上次失败", j.title),
                    "定时任务",
                );
                if matches!(group.source.as_str(), "openclaw" | "hermes") && j.title != "名称已隐藏"
                {
                    issue.job_hash = Some(hash(&j.title));
                }
                found.push(issue);
            }
        }
    }
    for r in &db.runs {
        if r.source != "monitor" || r.state == "stale" {
            continue;
        }
        let Some(Some(m)) = &r.metrics else { continue };
        if !fresh(&m.as_of, time) {
            continue;
        }
        for l in m.lanes.iter().flatten() {
            let Some(e) = l
                .events
                .iter()
                .find(|e| matches!(e.state.as_str(), "ok" | "failed"))
            else {
                continue;
            };
            if e.state != "failed"
                || !e
                    .finished_at
                    .as_deref()
                    .and_then(|at| stamp(at).ok())
                    .is_some_and(|at| (0..=WINDOW).contains(&(time - at)))
            {
                continue;
            }
            let fault = match e.reason.as_deref() {
                Some("timeout") => Fault::Timeout,
                Some("auth") => Fault::Auth,
                Some("rate_limit") => Fault::Limit,
                Some("network") => Fault::Network,
                Some("invalid_json") => Fault::Invalid,
                _ => Fault::Unspecified,
            };
            let mut s = signal(
                &r.device,
                &["run", &r.device, "monitor", &r.id],
                &l.code,
                e.finished_at.as_deref().unwrap_or_default(),
                fault,
                &format!("{} · {}", l.code, fault.label()),
                r.project.as_deref().unwrap_or("项目监测"),
            );
            s.case.failure = evidence::capture(l, &s.case);
            s.samples = l
                .events
                .iter()
                .filter_map(|v| {
                    let timed = v.state == "failed" && v.reason.as_deref() == Some("timeout");
                    if v.state != "ok" && !timed {
                        return None;
                    }
                    let ms = stamp(v.finished_at.as_deref()?).ok()? - stamp(&v.started_at).ok()?;
                    (ms > 0 && ms <= 86400000).then_some((ms as u32, timed))
                })
                .collect();
            found.push(s);
        }
    }
    found
}
fn problems(live: &Live, rows: &[Target], time: i64) -> Vec<Signal> {
    let mut items = observations(&live.snapshot, time);
    items.retain(|s| {
        live.checks.iter().any(|d| {
            d.id == s.case.origin
                && d.pending.is_empty()
                && !d.failed
                && d.error.is_none()
                && d.checked_at.as_deref().is_some_and(|t| fresh(t, time))
        })
    });
    for d in &live.snapshot.devices {
        let Some(c) = live.checks.iter().find(|c| c.id == d.id) else {
            continue;
        };
        if !c.pending.is_empty() || !c.checked_at.as_deref().is_some_and(|t| fresh(t, time)) {
            continue;
        }
        let fault = if d.link == "unknown" || c.error.is_some() {
            if rows
                .iter()
                .any(|r| r.id == d.id && r.profile == Profile::HomeAssistant)
            {
                Fault::Service
            } else {
                Fault::Connection
            }
        } else if c.failed
            || d.activity
                .as_ref()
                .is_some_and(|a| a.as_ref().is_none_or(|x| x.stale))
            || d.schedules.iter().any(|g| g.stale || g.jobs.is_none())
            || live.snapshot.runs.iter().any(|r| {
                r.device == d.id
                    && r.source == "monitor"
                    && (r.state == "stale" || matches!(r.metrics, Some(None)))
            })
        {
            Fault::Collector
        } else {
            continue;
        };
        let epoch = c.last_success_at.as_deref().unwrap_or("initial");
        items.push(signal(
            &d.id,
            &["device", &d.id],
            fault.label(),
            if fault == Fault::Collector {
                "collect"
            } else {
                epoch
            },
            fault,
            &format!("{} · {}", d.name, fault.label()),
            "设备巡检",
        ));
    }
    items
}

// Prompts contain only fixed categories and bounded numbers. A second agent gets
// the result of the sandbox checks, never the first agent's prose.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Action {
    Recheck,
    Backoff,
    Hold,
    Accept,
    Median,
    Tail,
    Earliest,
    Spacing,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Answer {
    action: Action,
    note: String,
}
fn command(profile: Profile) -> Result<&'static str> {
    Ok(match profile {
        Profile::Hermes => {
            r#"cd / && ~/.local/bin/hermes chat --oneshot --quiet --query-file - --ignore-rules --no-restore-cwd --source tool --max-turns 1 --toolsets todo --run-budget 70"#
        }
        Profile::OpenClaw => {
            r#"openclaw.cmd agent exec --config-override "{\"tools\":{\"deny\":[\"*\"]},\"agents\":{\"defaults\":{\"skipBootstrap\":true}}}" --timeout 75 --message-file - --json"#
        }
        Profile::Linux => {
            r#"cd / && timeout 100 codex exec --color never --ephemeral --ignore-rules --skip-git-repo-check --sandbox read-only --no-subagents --disable apps --disable plugins --disable hooks --disable shell_tool --disable unified_exec -c 'mcp_servers={}' -c 'web_search="disabled"' -c 'project_doc_max_bytes=0' -"#
        }
        _ => bail!("not a worker"),
    })
}
fn reply_body(profile: Profile, raw: &[u8]) -> Result<String> {
    let text = if profile == Profile::OpenClaw {
        let v: Value = serde_json::from_slice(raw)?;
        ensure!(
            v["ok"] == true
                && (v["bridgeCalls"] == json!({"search":0,"describe":0,"call":0})
                    || v["bridgeCalls"] == 0
                    || v["bridgeCalls"].as_array().is_some_and(Vec::is_empty))
        );
        v["final"]
            .as_str()
            .or_else(|| v.pointer("/payloads/0/text")?.as_str())
            .context("missing response")?
            .to_string()
    } else {
        std::str::from_utf8(raw)?.trim().to_string()
    };
    Ok(text)
}
fn json_reply<T: serde::de::DeserializeOwned>(profile: Profile, raw: &[u8]) -> Result<T> {
    let text = reply_body(profile, raw)?;
    serde_json::from_str(
        text.trim()
            .strip_prefix("```json")
            .and_then(|s| s.strip_suffix("```"))
            .unwrap_or(&text)
            .trim(),
    )
    .map_err(Into::into)
}
fn decode(profile: Profile, raw: &[u8]) -> Result<Answer> {
    let result: Answer = json_reply(profile, raw)?;
    ensure!(summary(&result.note) && result.note.encode_utf16().count() <= 68);
    Ok(result)
}
fn diagnosis(value: &[u8]) -> Option<Fault> {
    match std::str::from_utf8(value).ok()?.trim() {
        "CONNECTION" => Some(Fault::Network),
        "RATE" => Some(Fault::Limit),
        "TIMEOUT" => Some(Fault::Timeout),
        "AUTH" => Some(Fault::Auth),
        "AUTH_LOCKED" => Some(Fault::AuthLocked),
        "DELIVERY" => Some(Fault::Delivery),
        "FORMAT" => Some(Fault::Invalid),
        _ => None,
    }
}
// Only the selected action and CueUp's own checks cross the handoff. An
// agent's prose and the owner's comments never become another agent's input.
fn question(fault: Fault, review: Option<(Action, &Proof)>, detail: Option<Fault>) -> String {
    let network = matches!(detail, Some(Fault::Network | Fault::Timeout | Fault::Limit));
    let cause = detail
        .map(|f| format!("同次执行的记录显示{}。", f.label()))
        .unwrap_or_default();
    let role = if let Some((plan, proof)) = review {
        let choice = match plan {
            Action::Recheck => "同事建议重新读取状态。",
            Action::Backoff => "同事建议给只读请求增加有限重试。",
            Action::Hold => "同事建议先暂停，避免改动原任务。",
            _ => "同事没有给出可用的排查步骤。",
        };
        let evidence = match proof {
            Proof::Recovered => "CueUp 连续两次读到正常状态。证据充分用 accept，仍有疑问用 hold。",
            Proof::Tested(_) => {
                "两台机器已通过隔离故障测试和 2400 组时限模拟。没有部署，也没证据表明原任务已恢复。只判断间隔是否适合 CueUp 只读采集，适合用 accept，有风险用 hold。"
            }
            Proof::Blocked => "CueUp 复查后仍无法确认恢复。用 hold，指出还缺哪条记录、要核对什么。",
        };
        format!(
            "你是复核人。{choice}{evidence}直接回复同事，结合检查结果解释你同意什么或还担心什么。"
        )
    } else {
        let action = if matches!(fault, Fault::Timeout | Fault::Limit | Fault::Network) || network {
            "可选 backoff 在隔离环境测试只读请求的有限重试方案，或选 recheck 复查状态，需人工介入用 hold。"
        } else {
            "安全复查用 recheck，需升级、写入或改权限用 hold。"
        };
        format!("你先接手。{action}告诉同事你看到了什么、打算先查哪一步以及为什么。")
    };
    format!(
        "CueUp 报告{}。{cause}{role}用口语，具体简短，不重复套话。只能根据给出的事实判断，未知原因不要猜。不要假称看过日志、执行过检查或完成修复。不得调用工具、执行命令、写文件、重跑任务或外发。只答一个 JSON 对象，action 用指定的英文小写，note 写一到两句中文，总共不超过六十字，不含路径、地址、凭据。格式 {{\"action\":\"...\",\"note\":\"...\"}}",
        fault.label()
    )
}

fn check_result(proof: &Proof, plan: Action) -> &'static str {
    match (proof, plan) {
        (Proof::Recovered, _) => "我连续查了两次，原来的异常都没有再出现。还要等另一台设备复核。",
        (Proof::Tested(_), _) => {
            "另一台设备又做了 2400 组模拟，没有发现超时或重复写入。方案还没有用到原任务上。"
        }
        (Proof::Blocked, Action::Backoff) => {
            "我重新读取了状态，没能确认恢复。现有证据不够，暂时没有测试重试方案。"
        }
        (Proof::Blocked, _) => "我重新读取了状态，还没有足够证据确认恢复。我没有重跑原任务。",
    }
}
fn reserve_turn(p: &mut State, grant: &str, row: &Target, time: i64) -> Result<()> {
    ensure!(p.grant == grant && p.matches(row));
    p.turns.retain(|at| *at > time - WINDOW);
    p.turns.push(time);
    Ok(())
}
async fn consult(
    grant: &str,
    r: &Target,
    s: &Signal,
    review: Option<(Action, &Proof)>,
    detail: Option<Fault>,
) -> Result<(Answer, String)> {
    let mut prompt = question(s.case.fault, review, detail);
    if let Some(capture) = &s.case.failure {
        prompt.push_str(&format!(
            " 同一次失败的计时与步骤摘要 {}。没有记录的原因不得推断。",
            capture.observation()
        ));
    }
    if !s.samples.is_empty() {
        let stats = Repair::build(s);
        prompt.push_str(&format!(
            " 样本 {} 条，其中超时 {} 条。",
            stats.samples, stats.timeouts
        ));
    }
    if let Some((_, Proof::Tested(a))) = review {
        prompt.push_str(&format!(
            " 候选最多 {} 次尝试，初始退避 {} 毫秒，超过剩余时限即停止。",
            a.attempts, a.base_ms
        ));
    }
    request(grant, r, prompt).await
}
async fn request(grant: &str, r: &Target, prompt: String) -> Result<(Answer, String)> {
    agent_call(grant, r, prompt, decode, || Ok(()), false).await
}
async fn agent_call<T>(
    grant: &str,
    r: &Target,
    prompt: String,
    parse: fn(Profile, &[u8]) -> Result<T>,
    check: impl Fn() -> Result<()>,
    research: bool,
) -> Result<(T, String)> {
    permitted(grant, r)?;
    ensure!(crate::nearby::trusted(r).await);
    // Drafting and comparing multiple abstracts can take longer than the
    // short diagnostic turns. Only the time budget changes for this workflow.
    let cmd = command(r.profile)?;
    let (cmd, timeout) = if research {
        (
            cmd.replace("--run-budget 70", "--run-budget 210")
                .replace("--timeout 75", "--timeout 210")
                .replace("timeout 100 codex", "timeout 210 codex"),
            240,
        )
    } else {
        (cmd.to_string(), 120)
    };
    let id = Uuid::new_v4().simple().to_string();
    let raw = recovery::turn(
        grant,
        r,
        &id,
        recovery::Invocation::Assistant,
        (cmd, prompt, timeout, 65536),
        || {
            permitted(grant, r)?;
            check()?;
            store::edit(STATE, |p| reserve_turn(p, grant, r, now()))
        },
    )
    .await?;
    let ans = parse(r.profile, &raw)?;
    store::edit(STATE, |p: &mut State| {
        ensure!(p.grant == grant && p.matches(r));
        p.replies.insert(r.id.clone(), now());
        Ok(())
    })?;
    Ok((ans, id))
}

// Pure Python supplied by the binary, run from stdin without imports or file
// access. Candidate bytes are identical on both machines and at download.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Repair {
    base_ms: u32,
    attempts: u32,
    samples: usize,
    timeouts: usize,
}
impl Repair {
    fn valid(&self) -> bool {
        (250..=5000).contains(&self.base_ms)
            && self.attempts == 3
            && self.timeouts <= self.samples
            && self.samples <= 64
    }
    fn build(s: &Signal) -> Self {
        let mut latency: Vec<_> = s
            .samples
            .iter()
            .filter_map(|(ms, bad)| (!bad).then_some(*ms))
            .collect();
        latency.sort_unstable();
        let base_ms = if s.case.fault == Fault::Limit {
            5000
        } else {
            latency
                .get(latency.len() / 2)
                .copied()
                .unwrap_or(1000)
                .clamp(250, 5000)
        };
        Self {
            base_ms,
            attempts: 3,
            samples: s.samples.len(),
            timeouts: s.samples.iter().filter(|x| x.1).count(),
        }
    }
    fn code(&self) -> String {
        format!(
            "BASE_MS = {}\nMAX_ATTEMPTS = {}\n",
            self.base_ms, self.attempts
        ) + include_str!("retry.py")
    }
}
enum Proof {
    Tested(Repair),
    Recovered,
    Blocked,
}

async fn python(grant: &str, r: &Target, code: &str) -> Result<Vec<u8>> {
    permitted(grant, r)?;
    ensure!(crate::nearby::trusted(r).await);
    let cmd = match r.profile {
        Profile::Linux | Profile::Hermes => "python3 -I -B -",
        Profile::OpenClaw => "python -I -B -",
        _ => bail!("not enrolled"),
    };
    let out = recovery::turn(
        grant,
        r,
        &Uuid::new_v4().simple().to_string(),
        recovery::Invocation::Probe,
        (cmd.into(), code.into(), 15, 256),
        || permitted(grant, r),
    )
    .await?;
    Ok(out)
}
async fn isolate(grant: &str, r: &Target, patch: &Repair, verify: bool) -> Result<()> {
    ensure!(patch.valid());
    let code = patch.code()
        + if verify {
            include_str!("verify.py")
        } else {
            include_str!("exercise.py")
        };
    let out = python(grant, r, &code).await?;
    ensure!(std::str::from_utf8(&out)?.trim() == "PASS");
    Ok(())
}
fn recovered(snapshot: &Snapshot, case: &Case, task: &str, time: i64) -> bool {
    let Some(d) = snapshot.devices.iter().find(|d| d.id == case.origin) else {
        return false;
    };
    if d.link != "reachable" && d.link != "local" {
        return false;
    }
    match case.fault {
        Fault::Timing | Fault::Collision => false,
        Fault::Connection | Fault::Service => d.check != "unknown",
        Fault::Collector => {
            d.activity.as_ref().is_none_or(|a| {
                a.as_ref()
                    .is_some_and(|x| !x.stale && fresh(&x.as_of, time))
            }) && d
                .schedules
                .iter()
                .all(|g| !g.stale && g.jobs.is_some() && fresh(&g.as_of, time))
                && snapshot
                    .runs
                    .iter()
                    .filter(|r| r.device == d.id && r.source == "monitor")
                    .all(|r| {
                        r.state != "stale"
                            && matches!(&r.metrics,Some(Some(m)) if fresh(&m.as_of,time))
                    })
        }
        Fault::Schedule | Fault::Update => d
            .schedules
            .iter()
            .filter(|g| !g.stale && fresh(&g.as_of, time))
            .any(|g| {
                g.jobs.iter().flatten().any(|j| {
                    j.mode == "enabled"
                        && j.result == "ok"
                        && j.last_at
                            .as_deref()
                            .and_then(|t| stamp(t).ok())
                            .is_some_and(|t| {
                                t > case
                                    .assessment
                                    .as_ref()
                                    .map_or(case.failure_at, |a| a.failure_at)
                                    && t <= time
                            })
                        && g.jobs
                            .iter()
                            .flatten()
                            .filter(|item| item.title == j.title)
                            .count()
                            == 1
                        && task_key(&["job", &d.id, &g.source, &j.title]) == task
                })
            }),
        _ => snapshot
            .runs
            .iter()
            .filter(|r| {
                r.source == "monitor"
                    && r.state != "stale"
                    && r.device == d.id
                    && task_key(&["run", &r.device, "monitor", &r.id]) == task
            })
            .filter_map(|r| r.metrics.as_ref()?.as_ref())
            .filter(|m| fresh(&m.as_of, time))
            .any(|m| {
                m.lanes.iter().flatten().any(|l| {
                    hash(&format!("{}:{}", task, l.code)) == case.source
                        && l.events.first().is_some_and(|e| {
                            e.state == "ok"
                                && e.finished_at
                                    .as_deref()
                                    .and_then(|t| stamp(t).ok())
                                    .is_some_and(|t| t <= time)
                                && stamp(&e.started_at)
                                    .is_ok_and(|t| t > case.failure_at && t <= time)
                        })
                })
            }),
    }
}
async fn recheck(scans: &Arc<Refresh>, s: &Signal) -> Result<bool> {
    let waits = scans
        .start(Some(&s.case.origin))
        .context("missing target")?;
    Refresh::wait(waits).await?;
    let live = scans.read();
    Ok(live
        .checks
        .iter()
        .any(|c| c.id == s.case.origin && c.pending.is_empty() && !c.failed && c.error.is_none())
        && recovered(&live.snapshot, &s.case, &s.task, now()))
}

// Keep the first observation in memory. A restart, failed scan or revision
// change must never turn one reading into two. No extra model calls or retries.
type Readings = BTreeMap<(String, usize), i64>;
fn sample(t: &Thread, live: &Live, time: i64) -> Option<i64> {
    let c = t.automation.as_ref()?;
    let phase = t.events.iter().rev().find(|e| e.kind != Kind::Note)?.kind;
    if c.recovered_at.is_some()
        || !matches!(
            (c.stage, phase),
            (Stage::Hold, Kind::Claim)
                | (Stage::Tested, Kind::Submit)
                | (Stage::Stopped, Kind::Ask | Kind::Claim)
        )
    {
        return None;
    }
    let d = live.checks.iter().find(|d| d.id == c.origin)?;
    let at = d.checked_at.as_deref()?;
    if !d.pending.is_empty() || d.failed || d.error.is_some() || !fresh(at, time) {
        return None;
    }
    let checked = stamp(at).ok()?;
    (checked > t.events.last()?.at && recovered(&live.snapshot, c, t.task.as_deref()?, time))
        .then_some(checked)
}
fn confirmation(previous: &Readings, current: &Readings, t: &Thread) -> Option<i64> {
    let key = (t.id.clone(), t.events.len());
    let at = *current.get(&key)?;
    (1..=2 * model::TTL)
        .contains(&(at - previous.get(&key)?))
        .then_some(at)
}
fn add_recovery(t: &mut Thread, at: i64) -> Result<()> {
    let c = t.automation.as_mut().context("manual")?;
    c.recovered_at = Some(at);
    // Recovery of a monitored source says nothing about a lost reply.
    // Preserve Stopped, including its original requester and execution history.
    if c.stage == Stage::Hold {
        c.stage = Stage::Recovered;
        t.events.push(Event {
            actor: t.to.clone(),
            kind: Kind::Submit,
            at,
            text: "连续两轮复查正常，已归入团队结果。".into(),
            receipt: None,
            evidence: Some(
                "同一来源连续两轮检查正常。未重跑原任务或部署变更，无法据此归因于修复候选。".into(),
            ),
        });
    }
    t.validate()
}
fn follow_up(
    b: &Board,
    live: &Live,
    rows: &[Target],
    p: &State,
    previous: &mut Readings,
) -> Result<()> {
    let time = now();
    let current: Readings = b
        .iter()
        .filter_map(|t| {
            let origin = &t.automation.as_ref()?.origin;
            rows.iter().find(|r| {
                &r.id == origin
                    && (p.matches(r)
                        || matches!(r.profile, Profile::Local | Profile::HomeAssistant))
            })?;
            Some(((t.id.clone(), t.events.len()), sample(t, live, time)?))
        })
        .collect();
    if b.iter()
        .any(|t| confirmation(previous, &current, t).is_some())
    {
        store::edit(FILE, |board: &mut Board| {
            for t in board {
                if let Some(at) = confirmation(previous, &current, t) {
                    add_recovery(t, at)?;
                }
            }
            Ok(())
        })?;
    }
    *previous = current;
    Ok(())
}

// Thread reservation and deduplication share the same atomic transaction as
// human reviews. A lost response never causes an unattended second send.
// A newer, independently observed run may continue a parked schedule.
// Never replay the same observation, an uncertain send or a human decision.
fn repeat_schedule(t: &Thread, s: &Signal) -> bool {
    t.automation.as_ref().is_some_and(|c| {
        c.stage == Stage::Hold
            && matches!(c.fault, Fault::Schedule | Fault::Update)
            && c.source == s.case.source
            && c.fault == s.case.fault
            && c.origin == s.case.origin
            && s.case.failure_at > c.assessment.as_ref().map_or(c.failure_at, |a| a.failure_at)
            && t.events.iter().all(|e| e.actor != HUMAN)
            && t.events
                .iter()
                .rev()
                .find(|e| e.kind != Kind::Note)
                .is_some_and(|e| e.kind == Kind::Claim)
    })
}
fn duplicate(board: &Board, s: &Signal) -> bool {
    board.iter().any(|t| {
        t.automation.as_ref().is_some_and(|c| {
            if c.key == s.case.key {
                return true;
            }
            if c.source != s.case.source
                || t.events.iter().any(|e| e.kind == Kind::Approve)
                || repeat_schedule(t, s)
            {
                return false;
            }
            if s.study.is_some() && matches!(c.stage, Stage::Insight | Stage::Inconclusive) {
                return false;
            }
            // An interrupted dispatch must never be reopened by recovery alone.
            if c.stage == Stage::Stopped {
                return true;
            }
            let recovered = c.recovered_at.or_else(|| {
                (c.stage == Stage::Recovered)
                    .then(|| t.events.last().map(|e| e.at))
                    .flatten()
            });
            !recovered.is_some_and(|at| {
                s.case.failure_at > at && t.events.iter().all(|e| e.actor != HUMAN)
            })
        })
    })
}
fn begin(s: &Signal, from: &Target, to: &Target) -> Result<Option<String>> {
    let keys = members(&config::load()?);
    store::edit(FILE, |b: &mut Board| {
        if store::read::<State>(STATE)?
            .project_epoch(&s.project)
            .is_none()
            || duplicate(b, s)
        {
            return Ok(None);
        }
        if let Some(t) = b.iter_mut().find(|t| repeat_schedule(t, s)) {
            if t.from != format!("{}:main", from.id) || t.to != format!("{}:main", to.id) {
                return Ok(None);
            }
            t.automation = Some(s.case.clone());
            t.events.push(Event {
                actor: t.from.clone(),
                kind: Kind::Note,
                at: now(),
                text: "同一计划的新一次执行仍然失败。沿用本帖复核新证据，未重跑任务。".into(),
                receipt: None,
                evidence: None,
            });
            t.validate()?;
            return Ok(Some(t.id.clone()));
        }
        let ask_id = ask(
            b,
            &keys,
            &format!("{}:main", from.id),
            &format!("{}:main", to.id),
            Request {
                project: s.project.clone(),
                title: s.title.clone(),
                task: Some(s.task.clone()),
                text: if let Some(study) = &s.study {
                    study.description()
                } else {
                    format!(
                        "我发现{}。请先看看能查到什么，先别改原任务。",
                        s.case.fault.label()
                    )
                },
            },
        )?;
        let t = b.last_mut().unwrap();
        t.automation = Some(s.case.clone());
        t.validate()?;
        Ok(ask_id["id"].as_str().map(String::from))
    })
}
fn record(
    id: &str,
    kind: Kind,
    text: &str,
    reply: Option<String>,
    result: Option<(Stage, Option<Repair>, Option<String>)>,
) -> Result<()> {
    store::edit(FILE, |b: &mut Board| {
        let t = b.iter_mut().find(|t| t.id == id).context("missing")?;
        let case = t.automation.as_mut().context("manual")?;
        ensure!(case.stage == Stage::Working);
        let (stage, patch, evidence) = result.unwrap_or((Stage::Working, None, None));
        case.stage = stage;
        case.patch = patch;
        let claimed = kind == Kind::Claim && t.events.iter().any(|e| e.kind == Kind::Claim);
        t.events.push(Event {
            actor: if kind == Kind::Note && reply.is_some() {
                t.from.clone()
            } else {
                t.to.clone()
            },
            kind: if claimed { Kind::Note } else { kind },
            at: now(),
            text: text.into(),
            receipt: reply,
            evidence,
        });
        t.validate()
    })
}
fn halt(id: &str) -> Result<()> {
    record(
        id,
        Kind::Note,
        "本轮未取得完整凭证。请检查工作机与执行记录，已停止自动重试。",
        None,
        Some((Stage::Stopped, None, None)),
    )
}
fn agree(proof: Proof, answer: Action) -> (Stage, Option<Repair>, Option<String>) {
    if answer == Action::Accept {
        match proof {
            Proof::Recovered => {
                return (
                    Stage::Recovered,
                    None,
                    Some("两次重新采集均通过，第二台设备已复核。未主动重跑原任务。".into()),
                );
            }
            Proof::Tested(p) => {
                return (
                    Stage::Tested,
                    Some(p),
                    Some(
                        "两台工作机通过故障注入、写入保护和 2400 组时限模拟，未应用到原任务。"
                            .into(),
                    ),
                );
            }
            _ => {}
        }
    }
    let candidate = if let Proof::Tested(p) = proof {
        Some(p)
    } else {
        None
    };
    (Stage::Hold, candidate, None)
}
async fn investigate(
    scans: &Arc<Refresh>,
    grant: &str,
    s: &Signal,
    id: &str,
    from: &Target,
    to: &Target,
) -> Result<()> {
    if let Some(study) = &s.study {
        return explore::collaborate(study, grant, id, from, to).await;
    }
    let detail = repair::inspect(grant, from, s).await?;
    let connection = matches!(detail, Some(Fault::Network | Fault::Timeout | Fault::Limit));
    if let Some(category) = detail {
        store::edit(FILE, |b: &mut Board| {
            let t = b.iter_mut().find(|t| t.id == id).context("missing")?;
            ensure!(
                t.automation
                    .as_ref()
                    .is_some_and(|c| c.stage == Stage::Working && c.key == s.case.key)
            );
            repair::annotate(t, s.case.failure_at, category)
        })?;
    }
    let (plan, ticket) = consult(grant, to, s, None, detail).await?;
    record(id, Kind::Claim, &plan.note, Some(ticket), None)?;
    permitted(grant, from)?;
    let mut retried = recheck(scans, s).await?;
    // Only CueUp's own read-only probes are safe to retry. Never rerun a job.
    if !retried
        && plan.action == Action::Recheck
        && matches!(
            s.case.fault,
            Fault::Connection | Fault::Service | Fault::Collector
        )
    {
        tokio::time::sleep(Duration::from_secs(3)).await;
        permitted(grant, from)?;
        retried = recheck(scans, s).await?;
        if retried {
            record(
                id,
                Kind::Note,
                "已重新采集并恢复工作台上的设备数据，正在做第二次检查。",
                None,
                None,
            )?;
        }
    }
    let proof = if retried {
        tokio::time::sleep(Duration::from_secs(2)).await;
        permitted(grant, from)?;
        if recheck(scans, s).await? {
            Proof::Recovered
        } else {
            Proof::Blocked
        }
    } else if plan.action == Action::Backoff
        && (connection || matches!(s.case.fault, Fault::Network | Fault::Timeout | Fault::Limit))
    {
        let patch = Repair::build(s);
        isolate(grant, to, &patch, false).await?;
        record(
            id,
            Kind::Note,
            "已生成只读请求的退避修复候选，故障注入通过。请另一台设备检查超时边界与写入保护。",
            None,
            None,
        )?;
        isolate(grant, from, &patch, true).await?;
        Proof::Tested(patch)
    } else {
        Proof::Blocked
    };
    record(
        id,
        Kind::Note,
        check_result(&proof, plan.action),
        None,
        None,
    )?;
    let (verdict, ticket) = consult(grant, from, s, Some((plan.action, &proof)), detail).await?;
    // Keep the reviewer receipt and the typed decision in a single revision.
    store::edit(FILE, |b: &mut Board| {
        let t = b.iter_mut().find(|t| t.id == id).context("missing")?;
        let case = t.automation.as_mut().context("manual")?;
        ensure!(case.stage == Stage::Working && case.key == s.case.key && case.review.is_none());
        case.review = Some(Review::decide(&proof, verdict.action));
        t.events.push(Event {
            actor: t.from.clone(),
            kind: Kind::Note,
            at: now(),
            text: verdict.note,
            receipt: Some(ticket),
            evidence: None,
        });
        t.validate()
    })?;
    let mut result = agree(proof, verdict.action);
    let installed = result.0 == Stage::Tested
        && match &result.1 {
            Some(patch) => repair::install(grant, s, patch)?,
            None => false,
        };
    if installed {
        result.2=Some("两台工作机完成故障测试与 2400 组时限模拟。已为这台设备启用采集重试，原任务仍需成功记录。".into());
    }
    let (kind, text) = match result.0 {
        Stage::Recovered => (Kind::Submit, "两次复查均正常，原任务没有重跑。"),
        Stage::Tested if installed => (
            Kind::Submit,
            "我已把验证过的等待间隔用在 CueUp 读取这台设备的状态上。原任务按原计划运行，我会继续核对结果。",
        ),
        Stage::Tested => (
            Kind::Submit,
            "隔离修复候选已通过双机测试。通过复核只验收候选，不会改动原系统。",
        ),
        _ if result.1.is_some() => (
            Kind::Note,
            "隔离测试已通过，复核方提出保留意见，候选仍供查阅。未更改原任务。",
        ),
        _ => (
            Kind::Note,
            "这次检查还不能确认恢复。我会继续查看后续运行记录，没有重跑原任务。",
        ),
    };
    record(id, kind, text, None, Some(result))
}

// Retry is operator-only and always requires a new, matching observation.
// The thread supplies no command, label, model instruction or test content.
pub(crate) async fn retest(
    id: &str,
    revision: usize,
    projects: &'static [crate::projects::Project],
) -> Result<Value> {
    let p: State = store::read(STATE)?;
    ensure!(p.enabled && p.unmetered);
    let rows = config::load()?;
    let t = read()?
        .into_iter()
        .find(|t| t.id == id)
        .context("missing")?;
    let c = t.automation.as_ref().context("not automatic")?;
    ensure!(!matches!(c.fault, Fault::Timing | Fault::Collision));
    ensure!(revision == t.events.len() && retryable(&t));
    let role = |key: &str| {
        rows.iter()
            .find(|r| format!("{}:main", r.id) == key && p.matches(r))
    };
    let from = role(&t.from).context("unavailable")?;
    let to = role(&t.to).context("unavailable")?;
    let policy = guard::Policy::get()?;
    ensure!(policy.host(&from.id) != policy.host(&to.id));
    let scans = Refresh::new(rows.clone(), projects)?;
    survey(&scans, &rows, &p).await?;
    let live = scans.read();
    ensure!(ready(&live, from) && ready(&live, to));
    let signal = problems(&live, &rows, now())
        .into_iter()
        .find(|s| s.case.source == c.source && s.case.fault == c.fault && s.case.origin == c.origin)
        .context("no longer present")?;
    ensure!(rows.iter().any(|r| r.id == signal.case.origin
        && (p.matches(r) || matches!(r.profile, Profile::Local | Profile::HomeAssistant))));
    permitted(&p.grant, from)?;
    permitted(&p.grant, to)?;
    store::edit(FILE, |b: &mut Board| {
        let item = b.iter_mut().find(|v| v.id == id).context("missing")?;
        ensure!(item.events.len() == revision && retryable(item));
        item.automation = Some(signal.case.clone());
        item.events.push(Event {
            actor: item.from.clone(),
            kind: Kind::Note,
            at: now(),
            text: "已从来源再次确认故障，开始一次受限补测，保留前次记录。".into(),
            evidence: None,
            receipt: None,
        });
        item.validate()
    })?;
    if let Err(e) = investigate(&scans, &p.grant, &signal, id, from, to).await {
        halt(id)?;
        return Err(e);
    }
    Ok(json!({"reviewed":true}))
}
fn retryable(t: &Thread) -> bool {
    t.automation.as_ref().is_some_and(|c| {
        matches!(c.stage, Stage::Stopped | Stage::Hold) && c.recovered_at.is_none()
    }) || t
        .events
        .iter()
        .rev()
        .find(|e| e.kind != Kind::Note)
        .is_some_and(|e| e.kind == Kind::Return)
}

fn choose<'a>(workers: &[&'a Target], s: &Signal, n: usize) -> Option<(&'a Target, &'a Target)> {
    if workers.len() < 2 {
        return None;
    }
    let from = workers
        .iter()
        .copied()
        .find(|d| d.id == s.case.origin)
        .unwrap_or(workers[n % workers.len()]);
    let others: Vec<_> = workers
        .iter()
        .copied()
        .filter(|d| d.id != from.id)
        .collect();
    let preferred = match s.case.fault {
        Fault::Timing => Profile::Linux,
        Fault::Collision => Profile::Hermes,
        Fault::Update | Fault::Schedule => Profile::OpenClaw,
        Fault::Timeout | Fault::Network | Fault::Limit | Fault::Invalid | Fault::Unspecified => {
            Profile::Linux
        }
        _ => Profile::Hermes,
    };
    let to = others
        .iter()
        .copied()
        .find(|d| d.profile == preferred)
        .unwrap_or(others[n % others.len()]);
    Some((from, to))
}
fn ready(live: &Live, row: &Target) -> bool {
    live.checks.iter().any(|c| {
        c.id == row.id
            && c.error.is_none()
            && !c.failed
            && c.pending.is_empty()
            && c.checked_at.as_deref().is_some_and(|at| fresh(at, now()))
    }) && live.snapshot.devices.iter().any(|d| {
        d.id == row.id
            && d.link == "reachable"
            && matches!(
                (row.profile, d.check.as_str()),
                (Profile::Hermes, "process")
                    | (Profile::OpenClaw, "listener")
                    | (Profile::Linux, "cli")
            )
    })
}
async fn survey(scans: &Arc<Refresh>, rows: &[Target], p: &State) -> Result<()> {
    // Do not wake unrelated machines just because they appear in the inventory.
    let mut probes = vec![];
    for r in rows {
        if p.matches(r) || matches!(r.profile, Profile::Local | Profile::HomeAssistant) {
            probes.extend(scans.start(Some(&r.id)).context("missing device")?);
        }
    }
    ensure!(!probes.is_empty());
    // An invalid fragment is recorded on its own device. Finish the other
    // probes, rather than losing independent results from the rest of the team.
    for probe in probes {
        let _ = Refresh::wait(vec![probe]).await;
    }
    Ok(())
}
async fn cycle(
    scans: &Arc<Refresh>,
    rows: &[Target],
    p: &State,
    readings: &mut Readings,
) -> Result<()> {
    let current = config::load()?;
    let enrolled: Vec<_> = rows
        .iter()
        .filter(|r| p.matches(r) && current.iter().any(|d| d.id == r.id && p.matches(d)))
        .collect();
    let policy = guard::Policy::get()?;
    let hosts: HashSet<_> = enrolled.iter().map(|r| policy.host(&r.id)).collect();
    ensure!(
        enrolled.len() >= 2 && enrolled.len() == p.workers.len() && hosts.len() == enrolled.len()
    );
    survey(scans, rows, p).await?;
    if p.repair {
        repair::heal(scans, p, &enrolled).await?;
    }
    let live = scans.read();
    let board = read()?;
    follow_up(&board, &live, rows, p, readings)?;
    let mut queue = problems(&live, rows, now());
    queue.retain(|s| p.project_epoch(&s.project).is_some());
    if p.repair {
        repair::catch_up(scans, p, rows, &board, &queue).await?;
    }
    queue.extend(explore::discover(&live, &enrolled, now()));
    queue.retain(|s| {
        !duplicate(&board, s)
            && rows.iter().any(|r| {
                r.id == s.case.origin
                    && (p.matches(r)
                        || matches!(r.profile, Profile::Local | Profile::HomeAssistant))
            })
    });
    // Drain the queue in disjoint pairs. A busy worker defers work to fresh
    // observations instead of consuming a turn or putting a thread on hold.
    while !queue.is_empty() {
        let ledger = guard::status()?;
        let state: State = store::read(STATE)?;
        ensure!(state.grant == p.grant);
        let mut free: Vec<_> = enrolled
            .iter()
            .copied()
            .filter(|r| {
                ready(&live, r)
                    && ledger.idle_host(&policy, &r.id)
                    && ledger.capacity(&policy, &r.id, "agent", 512).is_ok()
            })
            .collect();
        free.sort_by_key(|r| state.replies.get(&r.id).copied().unwrap_or_default());
        let mut batch = vec![];
        let mut waiting = vec![];
        for s in queue {
            if state.project_epoch(&s.project).is_none() {
                continue;
            }
            let pair = if let Some(t) = board.iter().find(|t| repeat_schedule(t, &s)) {
                let worker = |id: &str| {
                    free.iter()
                        .copied()
                        .find(|r| format!("{}:main", r.id) == id)
                };
                worker(&t.from).zip(worker(&t.to))
            } else {
                choose(&free, &s, 0)
            };
            let Some((from, to)) = pair else {
                waiting.push(s);
                continue;
            };
            if s.study.is_some() && from.id != s.case.origin {
                waiting.push(s);
                continue;
            }
            free.retain(|d| d.id != from.id && d.id != to.id);
            batch.push((s, from, to));
        }
        if batch.is_empty() {
            break;
        }
        let results =
            futures_util::future::join_all(batch.into_iter().map(|(s, from, to)| async move {
                permitted(&p.grant, from)?;
                permitted(&p.grant, to)?;
                if let Some(id) = begin(&s, from, to)?
                    && investigate(scans, &p.grant, &s, &id, from, to)
                        .await
                        .is_err()
                {
                    halt(&id)?;
                }
                Ok::<_, anyhow::Error>(())
            }))
            .await;
        for result in results {
            result?
        }
        queue = waiting;
    }
    Ok(())
}
pub(crate) async fn watch(scans: Arc<Refresh>, rows: Vec<Target>) {
    let mut next = tokio::time::Instant::now();
    let mut grant = String::new();
    let mut readings = Readings::new();
    // Only the process holding the loopback listener can run this loop.
    if let Ok(b) = read() {
        for t in b.iter().filter(|t| {
            t.automation
                .as_ref()
                .is_some_and(|c| c.stage == Stage::Working)
        }) {
            let _ = halt(&t.id);
        }
    }
    loop {
        tokio::time::sleep(Duration::from_secs(5)).await;
        let Ok(p) = store::read::<State>(STATE) else {
            continue;
        };
        if !p.enabled
            || !p.unmetered
            || p.grant.is_empty()
            || (grant == p.grant && tokio::time::Instant::now() < next)
        {
            continue;
        }
        if grant != p.grant {
            readings.clear();
        }
        grant.clone_from(&p.grant);
        next = tokio::time::Instant::now() + Duration::from_secs(PERIOD);
        // Inspect in-doubt reservations before choosing free workers, even if
        // another team member is unavailable and the survey cannot complete.
        recovery::sweep(&rows, &p).await;
        let failed = cycle(&scans, &rows, &p, &mut readings).await.is_err();
        if failed {
            readings.clear();
        }
        let _ = store::edit(STATE, |s: &mut State| {
            ensure!(s.grant == p.grant);
            s.last = now();
            s.fault = failed;
            Ok(())
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn team() -> Vec<Target> {
        config::parse(
            br#"[
          {"name":"Lab","id":"lab","profile":"hermes","alias":"demo-lab","dispatch":true},
          {"name":"Linux","id":"linux","profile":"linux","alias":"demo-linux"},
          {"name":"Test","id":"test","profile":"openclaw","alias":"demo-pc","dispatch":true},
          {"name":"Desk","id":"desk","profile":"local"}]"#,
        )
        .unwrap()
    }
    fn database() -> Snapshot {
        let mut d = team()[0].device();
        d.link = "reachable".into();
        d.schedules=serde_json::from_value(json!([{
            "source":"hermes","asOf":model::iso(WINDOW),"stale":false,
            "jobs":[{"title":"自动检查","mode":"enabled","rate":"daily","result":"error","lastAt":model::iso(WINDOW-6000),"nextAt":null}]
        }])).unwrap();
        Snapshot {
            schema: 1,
            captured_at: model::iso(WINDOW),
            devices: vec![d],
            runs: vec![],
        }
    }
    #[test]
    fn only_fresh_unambiguous_signals_and_newer_success() {
        let mut db = database();
        let s = observations(&db, WINDOW).pop().unwrap();
        assert_eq!(s.task, "d5bcff72db7315c4");
        assert!(observations(&db, WINDOW + model::TTL + 1).is_empty());
        let first = db.devices[0].schedules[0].jobs.as_ref().unwrap()[0].clone();
        db.devices[0].schedules[0]
            .jobs
            .as_mut()
            .unwrap()
            .push(first.clone());
        assert!(observations(&db, WINDOW).is_empty());
        db.devices[0].schedules[0].jobs = Some(vec![first]);
        db.devices[0].schedules[0].jobs.as_mut().unwrap()[0].mode = "paused".into();
        assert!(observations(&db, WINDOW).is_empty());
        let j = &mut db.devices[0].schedules[0].jobs.as_mut().unwrap()[0];
        j.mode = "enabled".into();
        j.result = "ok".into();
        assert!(!recovered(&db, &s.case, &s.task, WINDOW));
        db.devices[0].schedules[0].jobs.as_mut().unwrap()[0].last_at =
            Some(model::iso(WINDOW - 500));
        assert!(recovered(&db, &s.case, &s.task, WINDOW));
    }
    #[test]
    fn latest_completed_lane_and_only_same_lane_can_recover() {
        let mut db = database();
        db.devices[0].schedules.clear();
        let mut e = json!({"state":"failed","startedAt":model::iso(WINDOW-1200),"finishedAt":model::iso(WINDOW-400),"reason":"timeout","attempts":1});
        db.runs=serde_json::from_value(json!([{"id":"monitor1","title":"check","device":"lab","source":"monitor","project":"QA","evidence":null,"state":"errors",
            "metrics":{"asOf":model::iso(WINDOW),"fresh":1,"total":1,"windowMinutes":30,"lastInputAt":null,"lastFinishedAt":null,"calls24h":1,"failed24h":1,
            "lanes":[{"code":"A1","calls":1,"failed":1,"lastInputAt":null,"events":[e]}]}}])).unwrap();
        let s = observations(&db, WINDOW).pop().unwrap();
        assert_eq!(s.samples, [(800, true)]);
        assert_eq!(s.case.lane(&s.task, &s.title), Some("A1"));
        assert_eq!(s.case.lane("other", &s.title), None);
        assert_eq!(s.case.lane(&s.task, "A2 · 调用超时"), None);
        let mut unknown = serde_json::to_value(&db).unwrap();
        unknown["runs"][0]["metrics"]["lanes"][0]["events"][0]["reason"] = json!("unknown");
        let undefined = observations(&serde_json::from_value(unknown).unwrap(), WINDOW)
            .pop()
            .unwrap();
        assert_eq!(undefined.case.fault, Fault::Unspecified);
        e["state"] = json!("ok");
        e["startedAt"] = json!(model::iso(WINDOW - 200));
        e["finishedAt"] = json!(model::iso(WINDOW));
        let lane = &mut db.runs[0]
            .metrics
            .as_mut()
            .unwrap()
            .as_mut()
            .unwrap()
            .lanes
            .as_mut()
            .unwrap()[0];
        lane.events.insert(0, serde_json::from_value(e).unwrap());
        assert!(observations(&db, WINDOW).is_empty());
        assert!(recovered(&db, &s.case, &s.task, WINDOW));
        db.runs[0]
            .metrics
            .as_mut()
            .unwrap()
            .as_mut()
            .unwrap()
            .lanes
            .as_mut()
            .unwrap()[0]
            .code = "B1".into();
        assert!(!recovered(&db, &s.case, &s.task, WINDOW));
    }
    #[test]
    fn pin_roles_hosts_and_count_without_a_quota() {
        let mut rows = team();
        let mut p = State {
            enabled: true,
            unmetered: true,
            grant: "example".into(),
            ..Default::default()
        };
        assert!(identity(&rows[3]).is_err());
        for row in &rows[..3] {
            p.workers.insert(row.id.clone(), identity(row).unwrap());
        }
        assert!(p.matches(&rows[1]));
        assert!(!rows[1].agent()); // no general-purpose Linux shell dispatch
        rows[0].dispatch = Some(false);
        assert!(!p.matches(&rows[0]));
        rows[1].alias = Some("different".into());
        assert!(!p.matches(&rows[1]));
        assert!(reserve_turn(&mut p, "old", &rows[2], 0).is_err());
        for _ in 0..100 {
            reserve_turn(&mut p, "example", &rows[2], 0).unwrap()
        }
        assert_eq!(p.requests(WINDOW - 1), 100);
        assert!(reserve_turn(&mut p, "example", &rows[2], WINDOW - 1).is_ok());
        assert!(reserve_turn(&mut p, "example", &rows[2], WINDOW).is_ok());
        assert_eq!(p.requests(WINDOW), 2);
        p.enabled = false;
        assert!(!p.matches(&rows[2]));
    }
    #[test]
    fn reviewer_gets_the_selected_step_and_observation_without_forwarding_prose() {
        let first = question(Fault::Unspecified, None, None);
        assert!(first.contains("原因未记录") && !first.contains("返回格式异常"));
        let follow = question(
            Fault::Unspecified,
            Some((Action::Recheck, &Proof::Blocked)),
            None,
        );
        assert!(follow.contains("同事建议重新读取状态") && follow.contains("无法确认恢复"));
        assert!(!follow.contains("用 accept"));
        let recovered = question(
            Fault::Schedule,
            Some((Action::Hold, &Proof::Recovered)),
            Some(Fault::Delivery),
        );
        assert!(recovered.contains("投递失败") && recovered.contains("同事建议先暂停"));
        for (proof, step, expected) in [
            (Proof::Blocked, Action::Recheck, "没有重跑"),
            (Proof::Blocked, Action::Backoff, "没有测试"),
            (Proof::Recovered, Action::Hold, "连续查了两次"),
            (
                Proof::Tested(Repair::build(&observations(&database(), WINDOW)[0])),
                Action::Backoff,
                "模拟",
            ),
        ] {
            let text = check_result(&proof, step);
            assert!(summary(text) && text.contains(expected));
        }
    }
    #[test]
    fn separated_workers_and_no_model_authority() {
        let mut s = observations(&database(), WINDOW).pop().unwrap();
        s.case.fault = Fault::Timeout;
        let nodes = team();
        assert!(choose(&[&nodes[1]], &s, 0).is_none());
        let (from, to) = choose(&[&nodes[0], &nodes[1], &nodes[2]], &s, 0).unwrap();
        assert_eq!((&*from.id, &*to.id), ("lab", "linux"));
        assert_eq!(agree(Proof::Blocked, Action::Accept).0, Stage::Hold);
        assert_eq!(agree(Proof::Recovered, Action::Hold).0, Stage::Hold);
        assert_eq!(
            agree(Proof::Tested(Repair::build(&s)), Action::Accept).0,
            Stage::Tested
        );
        assert!(command(Profile::Local).is_err());
        assert!(command(Profile::HomeAssistant).is_err());
        for bad in [
            r#"{"action":"accept","note":"ready","command":"example"}"#,
            r#"{"action":"deploy","note":"ok"}"#,
            r#"{"action":"accept","note":"https://invalid.test"}"#,
        ] {
            assert!(decode(Profile::Linux, bad.as_bytes()).is_err())
        }
        let answer = r#"{"action":"backoff","note":"try again"}"#;
        assert!(decode(Profile::Linux, answer.as_bytes()).is_ok());
        let mut v = json!({"ok":true,"bridgeCalls":[],"final":answer});
        assert!(decode(Profile::OpenClaw, v.to_string().as_bytes()).is_ok());
        v["bridgeCalls"] = json!({"search":0,"describe":0,"call":0});
        assert!(decode(Profile::OpenClaw, v.to_string().as_bytes()).is_ok());
        v["bridgeCalls"]["call"] = json!(1);
        assert!(decode(Profile::OpenClaw, v.to_string().as_bytes()).is_err());
        v["bridgeCalls"] = json!(1);
        assert!(decode(Profile::OpenClaw, v.to_string().as_bytes()).is_err());
    }
    #[test]
    fn same_incident_is_not_replayed_and_cannot_be_manually_relayed() {
        let s = observations(&database(), WINDOW).pop().unwrap();
        let keys = members(&team());
        let mut b = vec![];
        ask(
            &mut b,
            &keys,
            "lab:main",
            "linux:main",
            Request {
                task: Some(s.task.clone()),
                title: s.title.clone(),
                project: s.project.clone(),
                text: "check".into(),
            },
        )
        .unwrap();
        assert!(!duplicate(&b, &s));
        b[0].automation = Some(s.case.clone());
        let saved: Board = serde_json::from_slice(&serde_json::to_vec(&b).unwrap()).unwrap();
        assert!(duplicate(&saved, &s));
        assert!(prompt(&saved[0], "linux:main", 1).is_err());
        let id = saved[0].id.clone();
        assert!(
            post(
                &mut b,
                &keys,
                "linux:main",
                &id,
                1,
                Post {
                    kind: Kind::Claim,
                    text: "test".into(),
                    evidence: None,
                    receipt: None
                }
            )
            .is_err()
        );
        assert!(
            post(
                &mut b,
                &keys,
                HUMAN,
                &id,
                1,
                Post {
                    kind: Kind::Approve,
                    text: "test".into(),
                    evidence: None,
                    receipt: None
                }
            )
            .is_err()
        );
    }
    #[test]
    fn followup_needs_new_success_and_two_distinct_scans_without_human_intervention() {
        let mut db = database();
        let mut s = observations(&db, WINDOW).pop().unwrap();
        s.case.stage = Stage::Hold;
        let mut t = Thread {
            followups: vec![],
            article: None,
            id: hash("thread"),
            project: s.project,
            title: s.title,
            from: "lab:main".into(),
            to: "linux:main".into(),
            task: Some(s.task),
            automation: Some(s.case),
            events: vec![("lab:main", Kind::Ask), ("linux:main", Kind::Claim)]
                .into_iter()
                .map(|(actor, kind)| Event {
                    actor: actor.into(),
                    kind,
                    at: WINDOW - 300,
                    text: "check".into(),
                    receipt: None,
                    evidence: None,
                })
                .collect(),
        };
        let j = &mut db.devices[0].schedules[0].jobs.as_mut().unwrap()[0];
        j.result = "ok".into();
        j.last_at = Some(model::iso(WINDOW - 100));
        let mut live = Live {
            snapshot: db,
            checks: vec![crate::refresh::Diagnostic {
                id: "lab".into(),
                checked_at: Some(model::iso(WINDOW)),
                ..Default::default()
            }],
        };
        let before = Readings::from([(
            (t.id.clone(), t.events.len()),
            sample(&t, &live, WINDOW).unwrap(),
        )]);
        assert!(confirmation(&before, &before, &t).is_none());
        assert!(sample(&t, &live, WINDOW + model::TTL + 1).is_none());
        live.checks[0].failed = true;
        assert!(sample(&t, &live, WINDOW).is_none());
        live.checks[0].failed = false;
        live.checks[0].checked_at = Some(model::iso(WINDOW + 200));
        let after = Readings::from([(
            (t.id.clone(), t.events.len()),
            sample(&t, &live, WINDOW + 200).unwrap(),
        )]);
        let at = confirmation(&before, &after, &t).unwrap();
        let mut stopped: Thread = serde_json::from_value(json!(&t)).unwrap();
        stopped.automation.as_mut().unwrap().stage = Stage::Stopped;
        assert!(retryable(&stopped));
        assert_eq!(sample(&stopped, &live, WINDOW + 200), Some(at));
        add_recovery(&mut stopped, at).unwrap();
        assert_eq!(stopped.latest_at(), at);
        assert_eq!(stopped.automation.as_ref().unwrap().stage, Stage::Stopped);
        assert_eq!(stopped.events.len(), 2);
        assert_eq!(stopped.events.last().unwrap().kind, Kind::Claim);
        assert!(!retryable(&stopped));
        assert!(sample(&stopped, &live, WINDOW + 200).is_none());
        add_recovery(&mut t, at).unwrap();
        assert_eq!(t.events.last().unwrap().kind, Kind::Submit);
        assert!(confirmation(&before, &after, &t).is_none());
        assert_eq!(t.automation.as_ref().unwrap().recovered_at, Some(at));
        let c = t.automation.as_mut().unwrap();
        c.stage = Stage::Tested;
        c.recovered_at = None;
        live.checks[0].checked_at = Some(model::iso(WINDOW + 300));
        let at = sample(&t, &live, WINDOW + 300).unwrap();
        add_recovery(&mut t, at).unwrap();
        assert_eq!(t.events.len(), 3);
        assert_eq!(t.automation.as_ref().unwrap().stage, Stage::Tested);
        t.automation.as_mut().unwrap().recovered_at = None;
        for kind in [Kind::Return, Kind::Approve] {
            t.events.push(Event {
                actor: HUMAN.into(),
                kind,
                at: WINDOW + 235,
                text: "review".into(),
                receipt: None,
                evidence: None,
            });
            assert!(sample(&t, &live, WINDOW + 300).is_none());
            t.events.pop();
        }
    }
    #[test]
    fn new_failure_can_continue_a_held_schedule_but_never_an_uncertain_attempt() {
        let mut db = database();
        let mut original = observations(&db, WINDOW).pop().unwrap();
        original.case.stage = Stage::Hold;
        let mut b = vec![];
        ask(
            &mut b,
            &members(&team()),
            "lab:main",
            "linux:main",
            Request {
                project: original.project.clone(),
                title: original.title.clone(),
                task: Some(original.task.clone()),
                text: "check".into(),
            },
        )
        .unwrap();
        b[0].events.push(Event {
            actor: "linux:main".into(),
            kind: Kind::Claim,
            at: WINDOW,
            text: "claimed".into(),
            receipt: None,
            evidence: None,
        });
        b[0].automation = Some(original.case.clone());
        assert!(duplicate(&b, &original));
        db.devices[0].schedules[0].jobs.as_mut().unwrap()[0].last_at =
            Some(model::iso(WINDOW - 200));
        let next = observations(&db, WINDOW).pop().unwrap();
        assert!(repeat_schedule(&b[0], &next));
        assert!(!duplicate(&b, &next));
        b[0].automation.as_mut().unwrap().stage = Stage::Stopped;
        assert!(duplicate(&b, &next));
        b[0].automation.as_mut().unwrap().stage = Stage::Hold;
        b[0].events.push(Event {
            actor: HUMAN.into(),
            kind: Kind::Note,
            at: WINDOW,
            text: "wait".into(),
            receipt: None,
            evidence: None,
        });
        assert!(duplicate(&b, &next));
        assert_eq!(diagnosis(b"DELIVERY\n"), Some(Fault::Delivery));
        assert!(diagnosis(b"unknown log contents").is_none());
    }
    #[test]
    fn generated_repair_passes_both_independent_suites() {
        let mut s = observations(&database(), WINDOW).pop().unwrap();
        s.samples = vec![(10, false), (70000, true)];
        let patch = Repair::build(&s);
        assert_eq!(patch.base_ms, 250);
        for test in [include_str!("exercise.py"), include_str!("verify.py")] {
            let out = std::process::Command::new("python3")
                .args(["-I", "-B", "-c", &(patch.code() + test)])
                .output()
                .unwrap();
            assert!(out.status.success());
            assert_eq!(out.stdout, b"PASS\n");
        }
    }
}
