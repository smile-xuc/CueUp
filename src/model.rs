//! Schema shared by online responses, offline reports and the native CLI.
use anyhow::{Context, Result, ensure};
use chrono::{DateTime, SecondsFormat, Utc};
use regex::Regex;
use serde::{Deserialize, Deserializer, Serialize};
use std::{collections::HashSet, sync::LazyLock};

pub const TTL: i64 = 300_000;
pub fn now() -> i64 {
    Utc::now().timestamp_millis()
}
pub fn iso(ms: i64) -> String {
    DateTime::from_timestamp_millis(ms)
        .unwrap()
        .to_rfc3339_opts(SecondsFormat::Millis, true)
}
pub fn stamp(s: &str) -> Result<i64> {
    let t = DateTime::parse_from_rfc3339(s)?;
    ensure!(matches!(s.len(), 20 | 24) && s.ends_with('Z') && s.as_bytes()[10] == b'T');
    Ok(t.timestamp_millis())
}
pub fn old(at: &str, clock: i64) -> bool {
    stamp(at).map_or(true, |t| clock - t > TTL)
}
pub fn id(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 36
        && s.bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, b'_' | b'-'))
}
pub fn text(s: &str, max: usize) -> bool {
    !s.trim().is_empty()
        && s.encode_utf16().count() <= max
        && !s.contains(['<', '>'])
        && !s
            .chars()
            .any(|c| c < ' ' || matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}'))
}
pub fn safe_title(s: &str) -> bool {
    safe_summary(s, 96)
}
pub(crate) fn safe_summary(s: &str, limit: usize) -> bool {
    static BAD: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)@|\\|://|sk-|gh[pousr]_|github_pat_|api[_ -]?key|bearer |password|token|/Users/|/home/|[a-z0-9_-]{32}|\d{8}|(?:\d+\.){3}\d+").unwrap()
    });
    text(s, limit) && !BAD.is_match(s)
}
pub fn brand(s: &str) -> String {
    static OLD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i-u:\bcrewup\b)").unwrap());
    OLD.replace_all(s, "CueUp")
        .replace("一个人，也有一支团队。", "有想法？让团队一起上")
        .replace("一声令下，整个团队协同。", "有想法？让团队一起上")
        .replace("One cue. Your whole crew.", "Got an idea? Cue your crew.")
}

// Absence means not configured. Explicit null means a configured probe failed.
pub(crate) fn present<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    d: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(d).map(Some)
}
fn required<'de, D: Deserializer<'de>, T: Deserialize<'de>>(d: D) -> Result<T, D::Error> {
    T::deserialize(d)
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Snapshot {
    pub schema: u8,
    pub captured_at: String,
    pub devices: Vec<Device>,
    pub runs: Vec<Run>,
}
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Coordinator,
    Worker,
    Observer,
    Service,
}
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Compute {
    #[default]
    Unknown,
    Lan,
    Cloud,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Node {
    pub role: Role,
    pub compute: Compute,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub version: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub version_at: Option<String>,
}
impl Node {
    fn validate(&self, device: &Device) -> Result<()> {
        ensure!(self.role == Role::Worker || self.compute == Compute::Unknown);
        ensure!((self.role == Role::Service) == (device.runtime == "Home Assistant"));
        if self.role == Role::Worker {
            ensure!(
                matches!(device.runtime.as_str(), "Hermes" | "OpenClaw") && device.link != "local"
            );
        }
        if self.role == Role::Coordinator {
            ensure!(matches!(device.link.as_str(), "unknown" | "local"));
        }
        ensure!(self.version.is_some() == self.version_at.is_some());
        if let (Some(version), Some(at)) = (&self.version, &self.version_at) {
            static VERSION: LazyLock<Regex> =
                LazyLock::new(|| Regex::new(r"^[0-9]{1,5}\.[0-9]{1,5}\.[0-9]{1,5}$").unwrap());
            ensure!(self.role != Role::Service && VERSION.is_match(version));
            stamp(at)?;
        }
        Ok(())
    }
}
/// Logical roles never carry commands, account IDs or connection settings.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Bot {
    pub id: String,
    pub name: String,
    pub role: String,
    pub engine: String,
    pub avatar: u8,
}

pub fn bot_id(key: &str) -> bool {
    id(key) && key.as_bytes()[0].is_ascii_lowercase() && key.len() <= 24 && safe_title(key)
}

pub fn validate_bots(bots: &[Bot], allowed: bool) -> Result<()> {
    ensure!(bots.len() <= 12 && (bots.is_empty() || allowed));
    let mut ids = HashSet::new();
    for bot in bots {
        ensure!(bot_id(&bot.id) && !bot.id.starts_with("cu-") && ids.insert(&bot.id));
        ensure!(bot.id != "main" || bot.engine == "native");
        ensure!(
            [&bot.name, &bot.role]
                .iter()
                .all(|s| safe_title(s) && text(s, 24))
        );
        ensure!(
            bot.avatar <= 7
                && matches!(
                    bot.engine.as_str(),
                    "native" | "codex" | "claude" | "hermes" | "openclaw"
                )
        );
    }
    Ok(())
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Device {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub bots: Vec<Bot>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub node: Option<Node>,
    pub id: String,
    pub name: String,
    pub os: String,
    pub runtime: String,
    pub link: String,
    pub check: String,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present",
        rename = "sessions24h"
    )]
    pub sessions: Option<u32>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub activity: Option<Option<Activity>>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub schedules: Vec<Group>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Activity {
    pub groups: Vec<Channel>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub timeline: Vec<Channel>,
    pub as_of: String,
    pub stale: bool,
    pub limited: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Channel {
    pub channel: String,
    pub count: u32,
    pub last_at: String,
    pub signal: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Group {
    pub source: String,
    pub as_of: String,
    pub stale: bool,
    #[serde(deserialize_with = "required")]
    pub jobs: Option<Vec<Job>>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Job {
    pub title: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub needs: Vec<String>,
    pub mode: String,
    pub rate: String,
    pub result: String,
    #[serde(deserialize_with = "required")]
    pub last_at: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub previous_success_at: Option<String>,
    #[serde(deserialize_with = "required")]
    pub next_at: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Run {
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub context: Option<crate::sessions::Context>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub bot: Option<String>,
    #[serde(
        rename = "startedAt",
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub started_at: Option<String>,
    #[serde(
        rename = "recordedAt",
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub recorded_at: Option<String>,
    pub id: String,
    pub title: String,
    pub device: String,
    pub source: String,
    pub state: String,
    #[serde(deserialize_with = "required")]
    pub project: Option<String>,
    #[serde(deserialize_with = "required")]
    pub evidence: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub metrics: Option<Option<Metrics>>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Metrics {
    pub as_of: String,
    pub fresh: u32,
    pub total: u32,
    pub window_minutes: u32,
    #[serde(deserialize_with = "required")]
    pub last_input_at: Option<String>,
    #[serde(deserialize_with = "required")]
    pub last_finished_at: Option<String>,
    pub calls24h: u32,
    pub failed24h: u32,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub buckets: Option<[Bucket; 6]>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub lanes: Option<Vec<Lane>>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Bucket {
    pub calls: u32,
    pub failed: u32,
}

/// A bounded recent suffix, newest first. Never forward free-form error text.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Lane {
    pub code: String,
    pub calls: u32,
    pub failed: u32,
    #[serde(deserialize_with = "required")]
    pub last_input_at: Option<String>,
    pub events: Vec<Call>,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Call {
    pub started_at: String,
    #[serde(deserialize_with = "required")]
    pub finished_at: Option<String>,
    pub state: String,
    pub attempts: u16,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub reason: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub attempt_details: Option<Vec<Attempt>>,
}

// The source may describe each failed attempt, never include service URLs,
// exception text or arguments. The array's order supplies the attempt number.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Attempt {
    pub step: Step,
    pub elapsed_ms: u32,
    pub reason: String,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub http_status: Option<u16>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Step {
    Read,
    Connect,
    Inference,
    Decode,
    Validate,
    Deliver,
}
pub(crate) fn valid_reason(reason: &str) -> bool {
    matches!(
        reason,
        "timeout"
            | "rate_limit"
            | "auth"
            | "network"
            | "invalid_json"
            | "inference_or_json"
            | "unknown"
    )
}
pub(crate) fn valid_attempts(
    details: Option<&[Attempt]>,
    count: u16,
    total_ms: i64,
    reason: Option<&str>,
) -> bool {
    let Some(list) = details else { return true };
    !list.is_empty()
        && list.len() <= 16
        && list.len() == usize::from(count)
        && list.iter().all(|a| {
            valid_reason(&a.reason) && a.http_status.is_none_or(|s| (400..=599).contains(&s))
        })
        && list.iter().map(|v| i64::from(v.elapsed_ms)).sum::<i64>() <= total_ms
        && reason.is_none_or(|r| r == "unknown" || list.last().is_some_and(|v| v.reason == r))
}
impl Lane {
    fn validate(&self, at: i64) -> Result<()> {
        static CODE: LazyLock<Regex> =
            LazyLock::new(|| Regex::new(r"^[A-Z]{1,3}[0-9]{1,4}$").unwrap());
        ensure!(
            CODE.is_match(&self.code)
                && self.failed <= self.calls
                && self.events.len() <= 64
                && self.events.len() <= self.calls as usize
        );
        if let Some(t) = &self.last_input_at {
            ensure!(stamp(t)? <= at + 30_000);
        }
        let mut prev = at;
        let mut failures = 0;
        for e in &self.events {
            let start = stamp(&e.started_at)?;
            ensure!((at - 86_400_000..=prev).contains(&start) && (1..=999).contains(&e.attempts));
            prev = start;
            ensure!(matches!(
                e.state.as_str(),
                "ok" | "running" | "failed" | "ready" | "rejected" | "unknown"
            ));
            if let Some(t) = &e.finished_at {
                ensure!(e.state != "running" && (start..=at + 30_000).contains(&stamp(t)?));
            } else {
                ensure!(e.state != "ok");
            }
            if e.state == "failed" {
                failures += 1;
            }
            if let Some(reason) = &e.reason {
                ensure!(e.state == "failed" && valid_reason(reason));
            }
            if let Some(details) = &e.attempt_details {
                let end = stamp(e.finished_at.as_deref().context("missing attempt end")?)?;
                ensure!(
                    e.state == "failed"
                        && valid_attempts(
                            Some(details),
                            e.attempts,
                            end - start,
                            e.reason.as_deref()
                        )
                );
            }
        }
        ensure!(
            failures <= self.failed
                && self.failed - failures <= self.calls - self.events.len() as u32
        );
        Ok(())
    }
    pub fn recovered(&self) -> bool {
        if self.failed == 0
            || self.events.iter().filter(|e| e.state == "failed").count() != self.failed as usize
        {
            return false;
        }
        let mut end = i64::MIN;
        for failure in self.events.iter().filter(|e| e.state == "failed") {
            let Some(time) = failure.finished_at.as_deref().and_then(|s| stamp(s).ok()) else {
                return false;
            };
            end = end.max(time);
        }
        self.events
            .iter()
            .any(|e| e.state == "ok" && stamp(&e.started_at).is_ok_and(|time| time > end))
    }
}
impl Metrics {
    pub fn state(&self) -> Result<&'static str> {
        let at = stamp(&self.as_of)?;
        ensure!(
            (1..=10080).contains(&self.window_minutes)
                && self.total > 0
                && self.fresh <= self.total
                && self.total < 1_000_000_000
                && self.failed24h <= self.calls24h
                && self.calls24h < 1_000_000_000
        );
        for t in [&self.last_input_at, &self.last_finished_at]
            .into_iter()
            .flatten()
        {
            ensure!(stamp(t)? <= at + 30_000);
        }
        if self.fresh > 0 {
            ensure!(self.last_input_at.as_ref().is_some_and(|s| {
                stamp(s).is_ok_and(|t| at - t <= self.window_minutes as i64 * 60000)
            }));
        }
        if let Some(parts) = &self.buckets {
            ensure!(parts.iter().all(|b| b.failed <= b.calls));
            ensure!(
                parts.iter().map(|b| u64::from(b.calls)).sum::<u64>() == u64::from(self.calls24h)
            );
            ensure!(
                parts.iter().map(|b| u64::from(b.failed)).sum::<u64>() == u64::from(self.failed24h)
            );
        }
        let mut recovered = false;
        if let Some(lanes) = &self.lanes {
            ensure!(lanes.len() == self.total as usize && lanes.len() <= 64);
            let mut ids = HashSet::new();
            let mut fresh = 0;
            for lane in lanes {
                lane.validate(at)?;
                ensure!(ids.insert(&lane.code));
                if lane.last_input_at.as_deref().is_some_and(|s| {
                    stamp(s).is_ok_and(|t| at - t <= i64::from(self.window_minutes) * 60_000)
                }) {
                    fresh += 1;
                }
            }
            ensure!(fresh == self.fresh);
            ensure!(
                lanes.iter().map(|l| u64::from(l.calls)).sum::<u64>() == u64::from(self.calls24h)
            );
            ensure!(
                lanes.iter().map(|l| u64::from(l.failed)).sum::<u64>() == u64::from(self.failed24h)
            );
            recovered = self.failed24h > 0 && lanes.iter().all(|l| l.failed == 0 || l.recovered());
        }
        Ok(if self.fresh < self.total {
            "delayed"
        } else if recovered {
            "recovered"
        } else if self.failed24h > 0 {
            "errors"
        } else {
            "current"
        })
    }
}
impl Activity {
    pub fn validate(&self) -> Result<()> {
        stamp(&self.as_of)?;
        let mut seen = HashSet::new();
        ensure!(self.timeline.len() <= 64);
        for g in &self.groups {
            ensure!(seen.insert(&g.channel));
            ensure!(
                self.timeline
                    .iter()
                    .filter(|t| t.channel == g.channel)
                    .map(|t| u64::from(t.count))
                    .sum::<u64>()
                    <= u64::from(g.count)
            );
        }
        for g in self.groups.iter().chain(&self.timeline) {
            stamp(&g.last_at)?;
            ensure!(seen.contains(&g.channel) && (1..1_000_000_000).contains(&g.count));
            ensure!(matches!(
                g.channel.as_str(),
                "telegram" | "cron" | "terminal" | "api" | "other"
            ));
            ensure!(matches!(
                g.signal.as_str(),
                "closed" | "running" | "done" | "failed" | "aborted" | "unknown"
            ));
        }
        Ok(())
    }
}
impl Job {
    pub fn success(&self) -> Option<&str> {
        if self.result == "ok" {
            self.last_at.as_deref()
        } else {
            self.previous_success_at.as_deref()
        }
    }
    pub fn unknown(title: &str) -> Self {
        Self {
            title: title.into(),
            needs: vec![],
            mode: "unknown".into(),
            rate: "custom".into(),
            result: "unknown".into(),
            last_at: None,
            previous_success_at: None,
            next_at: None,
        }
    }
}

impl Group {
    pub fn observed(source: &str, jobs: Option<Vec<Job>>) -> Self {
        let mut group = Self {
            source: source.into(),
            as_of: iso(now()),
            stale: jobs.is_none(),
            jobs,
        };
        if group.validate().is_err() {
            group.jobs = None;
            group.stale = true;
        }
        group
    }

    pub fn validate(&self) -> Result<()> {
        static RATE: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(r"^(once|custom|every [1-9][0-9]{0,8}|cron [0-9*/?, -]{9,64})$").unwrap()
        });
        stamp(&self.as_of)?;
        ensure!(matches!(
            self.source.as_str(),
            "codex" | "hermes" | "openclaw" | "launchd"
        ));
        ensure!(self.jobs.is_some() || self.stale);
        if let Some(jobs) = &self.jobs {
            ensure!(jobs.len() <= 300);
            for j in jobs {
                ensure!(safe_title(&j.title) && RATE.is_match(&j.rate));
                ensure!(
                    j.needs.len() <= 5
                        && j.needs.iter().all(|n| matches!(
                            n.as_str(),
                            "thread" | "workspace" | "ssh" | "launchd" | "directory"
                        ))
                );
                ensure!(matches!(
                    j.mode.as_str(),
                    "enabled" | "paused" | "complete" | "unknown"
                ));
                ensure!(matches!(
                    j.result.as_str(),
                    "ok" | "error" | "unknown" | "running" | "skipped"
                ));
                if let Some(t) = &j.last_at {
                    stamp(t)?;
                }
                if let Some(t) = &j.previous_success_at {
                    ensure!(j.result != "ok" && stamp(t)? <= stamp(&self.as_of)?);
                }
                if let Some(t) = &j.next_at {
                    ensure!(j.mode == "enabled");
                    stamp(t)?;
                }
            }
        }
        Ok(())
    }
}
impl Snapshot {
    pub fn validate(&self) -> Result<()> {
        ensure!(
            self.schema == 1 && (1..=100).contains(&self.devices.len()) && self.runs.len() <= 500
        );
        static CAPTURE: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?(?:Z|[+-]\d\d:\d\d)$").unwrap()
        });
        ensure!(CAPTURE.is_match(&self.captured_at));
        DateTime::parse_from_rfc3339(&self.captured_at)?;
        let mut devices = HashSet::new();
        for d in &self.devices {
            ensure!(id(&d.id) && devices.insert(&d.id));
            ensure!([&d.name, &d.os, &d.runtime].iter().all(|s| text(s, 36)));
            ensure!(
                matches!(d.link.as_str(), "reachable" | "local" | "unknown")
                    && matches!(
                        d.check.as_str(),
                        "cli" | "listener" | "process" | "unknown" | "ha_web"
                    )
            );
            validate_bots(
                &d.bots,
                d.runtime != "Home Assistant"
                    && d.link != "local"
                    && d.node
                        .as_ref()
                        .is_none_or(|n| !matches!(n.role, Role::Coordinator | Role::Service)),
            )?;
            if let Some(node) = &d.node {
                node.validate(d)?;
            }
            if d.check == "ha_web" {
                ensure!(d.runtime == "Home Assistant" && d.link == "reachable");
            }
            if let Some(Some(a)) = &d.activity {
                a.validate()?;
            }
            let mut sources = HashSet::new();
            for g in &d.schedules {
                ensure!(sources.insert(&g.source));
                g.validate()?;
            }
        }
        let mut runs = HashSet::new();
        for r in &self.runs {
            ensure!(
                id(&r.id)
                    && runs.insert(&r.id)
                    && devices.contains(&r.device)
                    && text(&r.title, 60)
            );
            ensure!(
                r.project.as_ref().is_none_or(|s| text(s, 40))
                    && r.evidence.as_ref().is_none_or(|s| text(s, 96))
            );
            ensure!(
                r.bot
                    .as_deref()
                    .is_none_or(|key| r.source == "desk" && bot_id(key))
            );
            if let Some(context) = &r.context {
                ensure!(
                    r.source == "desk"
                        && r.bot.is_some()
                        && r.id
                            .strip_prefix("cli-")
                            .is_some_and(crate::sessions::identifier)
                );
                context.validate(&r.state)?;
            }
            match (&r.started_at, &r.recorded_at) {
                (None, None) => (),
                (Some(a), Some(b)) => ensure!(r.source != "monitor" && stamp(a)? <= stamp(b)?),
                _ => anyhow::bail!("incomplete run times"),
            }
            if r.source == "monitor" {
                ensure!(r.project.is_some());
                match &r.metrics {
                    Some(Some(m)) => ensure!(r.state == m.state()? || r.state == "stale"),
                    Some(None) => ensure!(r.state == "unknown"),
                    None => anyhow::bail!("missing metrics"),
                }
            } else {
                ensure!(
                    matches!(r.source.as_str(), "desk" | "telegram" | "app" | "local")
                        && r.metrics.is_none()
                );
                ensure!(matches!(
                    r.state.as_str(),
                    "running" | "waiting" | "review" | "accepted" | "unknown"
                ));
                ensure!(r.state != "accepted" || r.evidence.is_some());
            }
        }
        Ok(())
    }

    pub fn normalize(&mut self) {
        for d in &mut self.devices {
            d.name = brand(&d.name);
            d.runtime = brand(&d.runtime);
            for j in d
                .schedules
                .iter_mut()
                .filter_map(|g| g.jobs.as_mut())
                .flatten()
            {
                j.title = brand(&j.title);
            }
        }
        for r in &mut self.runs {
            r.title = brand(&r.title);
            r.project = r.project.as_deref().map(brand);
            r.evidence = r.evidence.as_deref().map(brand);
        }
    }
    pub fn reconcile(&mut self, previous: &Self) {
        for d in &mut self.devices {
            let Some(old) = previous
                .devices
                .iter()
                .find(|o| o.id == d.id && o.runtime == d.runtime)
            else {
                continue;
            };
            if let (Some(None), Some(Some(a))) = (&d.activity, &old.activity) {
                d.activity = Some(Some(Activity {
                    stale: true,
                    ..a.clone()
                }));
            }
            for g in &mut d.schedules {
                // Preserve a known success if a later attempt is running or has failed.
                // Never guess identity for redacted names or duplicate schedules.
                if let Some(jobs) = g.jobs.as_mut()
                    && let Some(before) = old
                        .schedules
                        .iter()
                        .find(|o| o.source == g.source)
                        .and_then(|o| o.jobs.as_ref())
                    && !g.stale
                {
                    for i in 0..jobs.len() {
                        let job = &jobs[i];
                        if job.result == "ok"
                            || job.title == "名称已隐藏"
                            || job.previous_success_at.is_some()
                        {
                            continue;
                        }
                        let same =
                            |other: &&Job| other.title == job.title && other.rate == job.rate;
                        let mut prior = before.iter().filter(same);
                        if let Some(at) = prior.next().and_then(Job::success)
                            && prior.next().is_none()
                            && jobs.iter().filter(same).count() == 1
                            && stamp(at).is_ok_and(|t| {
                                stamp(&g.as_of)
                                    .is_ok_and(|now| (0..86_400_000).contains(&(now - t)))
                            })
                        {
                            jobs[i].previous_success_at = Some(at.into());
                        }
                    }
                }
                if g.jobs.is_none()
                    && let Some(before) = old.schedules.iter().find(|o| o.source == g.source)
                {
                    g.jobs = before.jobs.clone();
                    if g.jobs.is_some() {
                        g.as_of = before.as_of.clone();
                        g.stale = true
                    }
                }
            }
        }
        for r in &mut self.runs {
            if matches!(r.metrics, Some(None))
                && let Some(origin) = previous.runs.iter().find(|o| {
                    r.id == o.id
                        && r.device == o.device
                        && r.project == o.project
                        && r.title == o.title
                        && matches!(o.metrics, Some(Some(_)))
                })
            {
                r.metrics = origin.metrics.clone();
                r.state = "stale".into();
            }
        }
    }
}
