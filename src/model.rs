//! Schema shared by online responses, offline reports and the native CLI.
use anyhow::{Result, ensure};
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
    static BAD: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)@|\\|://|sk-|gh[pousr]_|github_pat_|api[_ -]?key|bearer |password|token|/Users/|/home/|[a-z0-9_-]{32}|\d{8}|(?:\d+\.){3}\d+").unwrap()
    });
    text(s, 96) && !BAD.is_match(s)
}
pub fn brand(s: &str) -> String {
    static OLD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i-u:\bcrewup\b)").unwrap());
    OLD.replace_all(s, "CueUp")
        .replace("一个人，也有一支团队。", "一声令下，整个团队协同。")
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
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Device {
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
    pub mode: String,
    pub rate: String,
    pub result: String,
    #[serde(deserialize_with = "required")]
    pub last_at: Option<String>,
    #[serde(deserialize_with = "required")]
    pub next_at: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Run {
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
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Bucket {
    pub calls: u32,
    pub failed: u32,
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
        Ok(if self.fresh < self.total {
            "delayed"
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
        for g in &self.groups {
            stamp(&g.last_at)?;
            ensure!(seen.insert(&g.channel) && (1..1_000_000_000).contains(&g.count));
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
    pub fn unknown(title: &str) -> Self {
        Self {
            title: title.into(),
            mode: "unknown".into(),
            rate: "custom".into(),
            result: "unknown".into(),
            last_at: None,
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
                    && matches!(d.check.as_str(), "cli" | "listener" | "process" | "unknown")
            );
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
