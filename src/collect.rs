use crate::{
    config::{Profile, Target},
    model::*,
    process::ssh,
    projects::{self, Project},
};
use anyhow::{Result, ensure};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{env, os::unix::fs::PermissionsExt};

const HERMES: &str = r#"if launchctl list | awk '$3 == "ai.hermes.gateway" && $1 ~ /^[0-9]+$/ {ok=1} END {exit !ok}'; then echo crew:process; else echo crew:unknown; fi
if test -f "$HOME/.hermes/state.db"; then sqlite3 -readonly "$HOME/.hermes/state.db" "SELECT count(*) FROM sessions WHERE started_at BETWEEN unixepoch()-86400 AND unixepoch();" 2>/dev/null || true; fi"#;
// Keep the same exact loopback listener test without loading the NetTCPIP module.
const WINDOWS: &str = r#"$ready=$false; try { $ready=[bool]([System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() | Where-Object { $_.Address.Equals([System.Net.IPAddress]::Loopback) -and $_.Port -eq 18789 }) } catch {}; if ($ready) { Write-Output crew:listener } else { Write-Output crew:unknown }"#;
const LINUX: &str = "if mise which codex >/dev/null 2>&1 || command -v codex >/dev/null 2>&1; then echo crew:cli; else echo crew:unknown; fi";

fn probe(profile: Profile, observe: bool) -> String {
    match profile {
        Profile::Hermes if observe => format!(
            r#"if test -f "$HOME/.hermes/state.db"; then
sqlite3 -batch -bail -noheader -separator '|' -readonly "$HOME/.hermes/state.db" "{}" 2>/dev/null || true
fi"#,
            include_str!("probes/hermes.sql")
        ),
        Profile::Hermes => HERMES.into(),
        Profile::OpenClaw => {
            let script = if observe {
                // Keep native stderr redirection inside cmd. Windows PowerShell
                // can otherwise throw on CLI warnings even with exit code zero.
                include_str!("probes/windows.ps1")
                    .split_whitespace()
                    .collect::<Vec<_>>()
                    .join(" ")
            } else {
                WINDOWS.to_owned()
            };
            format!(r#"powershell -NoProfile -NonInteractive -Command "{script}""#)
        }
        Profile::Linux => LINUX.into(),
        Profile::Local | Profile::HomeAssistant => unreachable!(),
    }
}
fn activity(raw: &str, profile: Profile, at: i64) -> Result<Activity> {
    let mut groups = vec![];
    let mut timeline = vec![];
    let mut end = None;
    for line in raw.lines() {
        if let Some(flag) = line.strip_prefix("activity-end|") {
            ensure!(end.is_none() && matches!(flag, "0" | "1"));
            end = Some(flag == "1");
        } else if let Some(data) = line
            .strip_prefix("activity|")
            .or_else(|| line.strip_prefix("moment|"))
        {
            let event = line.starts_with("moment|");
            let fields = data.split('|').collect::<Vec<_>>();
            let [channel, count, time, signal] = fields[..] else {
                anyhow::bail!("invalid activity")
            };
            ensure!(
                end.is_none()
                    && (if event {
                        timeline.len() < 64
                    } else {
                        groups.len() < 5
                    })
                    && time.len() == 10
                    && time.bytes().all(|c| c.is_ascii_digit())
            );
            ensure!(
                count.len() <= 9
                    && !count.starts_with('0')
                    && count.bytes().all(|c| c.is_ascii_digit())
            );
            ensure!(if profile == Profile::Hermes {
                matches!(signal, "unknown" | "closed")
            } else {
                signal != "closed"
            });
            let ms = time.parse::<i64>()? * 1000;
            ensure!((-300000..=86700000).contains(&(at - ms)));
            (if event { &mut timeline } else { &mut groups }).push(Channel {
                channel: channel.into(),
                count: count.parse()?,
                last_at: iso(ms),
                signal: signal.into(),
            });
        }
    }
    let a = Activity {
        groups,
        timeline,
        as_of: iso(at),
        stale: false,
        limited: end.ok_or_else(|| anyhow::anyhow!("missing end"))?,
    };
    a.validate()?;
    ensure!(
        profile != Profile::OpenClaw
            || a.groups.iter().map(|g| u64::from(g.count)).sum::<u64>() <= 100
    );
    Ok(a)
}
#[derive(Clone, Copy, PartialEq, Eq, serde::Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub enum Part {
    Check,
    Version,
    Equipment,
    Models,
    Activity,
    Schedules,
    Projects,
}

pub enum Update {
    Version(Option<String>),
    Equipment(Option<crate::equipment::Equipment>),
    Models(Option<Vec<crate::inference::Model>>),
    Check {
        link: &'static str,
        check: &'static str,
        sessions: Option<u32>,
        error: Option<&'static str>,
    },
    Activity(Option<Activity>),
    Schedules(Vec<Group>),
    Projects(Vec<Run>),
}

pub fn plan(row: &Target, projects: &[Project]) -> Vec<Part> {
    let mut parts = vec![Part::Check];
    if row.profile != Profile::HomeAssistant {
        parts.push(Part::Version);
        if row.capabilities == Some(true) {
            parts.push(Part::Equipment);
            if crate::guard::Policy::get().is_ok_and(|p| crate::inference::enabled(row, &p)) {
                parts.push(Part::Models)
            }
        }
    }
    if row.observe == Some(true) {
        parts.push(Part::Activity);
    }
    if row.schedules == Some(true) || row.launch_agents.is_some() {
        parts.push(Part::Schedules);
    }
    if projects.iter().any(|p| p.device == row.id) {
        parts.push(Part::Projects);
    }
    parts
}

pub async fn sample(row: &Target, projects: &[Project], part: Part) -> Update {
    if row.linked.is_some() && !crate::nearby::trusted(row).await {
        return match part {
            Part::Version => Update::Version(None),
            Part::Equipment => Update::Equipment(None),
            _ => Update::Check {
                link: "unknown",
                check: "unknown",
                sessions: None,
                error: Some("identity"),
            },
        };
    }
    match part {
        Part::Check => check(row).await,
        Part::Version => Update::Version(version(row).await),
        Part::Models => Update::Models(crate::inference::sample(row).await.ok()),
        Part::Equipment => Update::Equipment(crate::equipment::probe(row).await.ok()),
        Part::Activity => {
            let command = probe(row.profile, true);
            let data = ssh(row, &command, &[], 22, 8192)
                .await
                .ok()
                .and_then(|out| activity(&String::from_utf8_lossy(&out), row.profile, now()).ok());
            Update::Activity(data)
        }
        Part::Schedules => Update::Schedules(schedules(row).await),
        Part::Projects => {
            Update::Projects(projects::collect(std::slice::from_ref(row), projects).await)
        }
    }
}

// Retain only the CLI's numeric version, never its build hash, paths or extra banner lines.
fn parse_version(profile: Profile, data: &[u8]) -> Option<String> {
    let prefix = match profile {
        Profile::Local | Profile::Linux => "codex-cli",
        Profile::Hermes => "Hermes Agent",
        Profile::OpenClaw => "OpenClaw",
        Profile::HomeAssistant => return None,
    };
    let text = std::str::from_utf8(data).ok()?;
    let value = text
        .lines()
        .find_map(|line| line.trim().strip_prefix(prefix)?.strip_prefix(' '))?;
    let word = value.split_whitespace().next()?;
    let v = word.strip_prefix('v').unwrap_or(word);
    let mut parts = v.split('.');
    (parts.clone().count() == 3
        && parts.all(|n| (1..=5).contains(&n.len()) && n.bytes().all(|b| b.is_ascii_digit())))
    .then(|| v.to_owned())
}
async fn version(row: &Target) -> Option<String> {
    let cmd = match row.profile {
        Profile::Hermes => "~/.local/bin/hermes --version",
        Profile::OpenClaw => "openclaw.cmd --version",
        Profile::Linux => {
            r#"if bin=$(mise which codex 2>/dev/null); then "$bin" --version; else codex --version; fi"#
        }
        Profile::Local => {
            let mut cmd = tokio::process::Command::new("codex");
            cmd.arg("--version");
            return parse_version(
                row.profile,
                &crate::process::run(cmd, &[], 4, 8192).await.ok()?,
            );
        }
        Profile::HomeAssistant => return None,
    };
    parse_version(row.profile, &ssh(row, cmd, &[], 15, 8192).await.ok()?)
}

async fn check(row: &Target) -> Update {
    let mut link = "unknown";
    let mut check = "unknown";
    let mut sessions = None;
    let mut error = None;
    if row.profile == Profile::HomeAssistant {
        match crate::home_assistant::check(row.address.expect("validated address")).await {
            Ok(()) => {
                link = "reachable";
                check = "ha_web";
            }
            Err(reason) => error = Some(reason),
        }
    } else if row.profile == Profile::Local {
        link = "local";
        if env::split_paths(&env::var_os("PATH").unwrap_or_default()).any(|dir| {
            dir.is_absolute()
                && dir
                    .join("codex")
                    .metadata()
                    .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
        }) {
            check = "cli";
        } else {
            error = Some("cli");
        }
    } else {
        let name = match row.profile {
            Profile::Hermes => "process",
            Profile::OpenClaw => "listener",
            _ => "cli",
        };
        let command = probe(row.profile, false);
        match ssh(row, &command, &[], 12, 8192).await {
            Ok(out) => {
                link = "reachable";
                let raw = String::from_utf8_lossy(&out);
                let marker = format!("crew:{name}");
                if raw.lines().any(|s| s == marker) {
                    check = name;
                } else {
                    error = Some(name);
                }
                if row.profile == Profile::Hermes {
                    let mut lines = raw.lines();
                    if lines.any(|s| s == marker || s == "crew:unknown")
                        && let Some(n) = lines.next()
                        && n.len() <= 9
                        && n.bytes().all(|c| c.is_ascii_digit())
                    {
                        sessions = n.parse().ok();
                    }
                }
            }
            Err(e) => {
                error = Some(if e.is::<tokio::time::error::Elapsed>() {
                    "timeout"
                } else {
                    "ssh"
                })
            }
        }
    }
    Update::Check {
        link,
        check,
        sessions,
        error,
    }
}

fn digest(s: &str) -> String {
    use std::fmt::Write;
    let mut hex = String::with_capacity(64);
    for byte in Sha256::digest(s.as_bytes()) {
        write!(hex, "{byte:02x}").unwrap();
    }
    hex
}
fn read_group(row: &Target, source: &str, value: Value) -> Result<Vec<Job>> {
    if source != "launchd" {
        return Ok(serde_json::from_value(value)?);
    }
    ensure!(value.is_object());
    let mut result = vec![];
    for (label, title) in row.launch_agents.as_ref().unwrap() {
        let mut job: Job = if let Some(data) = value.get(digest(label)) {
            serde_json::from_value(data.clone())?
        } else {
            Job::unknown(title)
        };
        job.title = title.clone();
        result.push(job)
    }
    Ok(result)
}
async fn schedules(row: &Target) -> Vec<Group> {
    if row.profile == Profile::HomeAssistant {
        return vec![];
    }
    if row.profile == Profile::Local {
        return crate::local::schedules(row).await;
    }
    let mut sources = vec![];
    if row.schedules == Some(true) {
        sources.push(match row.profile {
            Profile::Hermes => "hermes",
            Profile::OpenClaw => "openclaw",
            Profile::Linux | Profile::Local | Profile::HomeAssistant => unreachable!(),
        });
    }
    if row.launch_agents.is_some() {
        sources.push("launchd");
    }
    if sources.is_empty() {
        return vec![];
    }
    let hashes: Vec<_> = row
        .launch_agents
        .iter()
        .flat_map(|map| map.keys().map(|s| digest(s)))
        .collect();
    let code = include_str!("../scripts/schedules.py")
        .replace("ALLOWED = []", &format!("ALLOWED = {hashes:?}"));
    let python = if row.profile == Profile::OpenClaw {
        "python"
    } else {
        "python3"
    };
    let command = format!("{python} -I -B - {}", sources.join(" "));
    let mut data: Value = ssh(row, &command, code.as_bytes(), 22, 262144)
        .await
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    sources
        .into_iter()
        .map(|source| {
            let jobs = data
                .get_mut(source)
                .and_then(|v| read_group(row, source, v.take()).ok());
            Group::observed(source, jobs)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn versions_ignore_other_banner_fields() {
        assert_eq!(
            parse_version(
                Profile::Hermes,
                b"Hermes Agent v1.2.3 (2026.8.2)\nPython 3.10.4"
            )
            .as_deref(),
            Some("1.2.3")
        );
        assert_eq!(
            parse_version(Profile::OpenClaw, b"OpenClaw 2030.2.1 hash\r\n").as_deref(),
            Some("2030.2.1")
        );
        assert_eq!(
            parse_version(Profile::Linux, b"codex-cli 0.4.1\n").as_deref(),
            Some("0.4.1")
        );
        for bad in [
            "Other 1.2.3",
            "codex-cli 1.2.3.4",
            "codex-cli 1.2.3/extra",
            "codex-cli 1.2.x",
        ] {
            assert!(parse_version(Profile::Local, bad.as_bytes()).is_none());
        }
    }
    #[test]
    fn windows_observation_redirects_native_warnings_before_powershell() {
        let cmd = probe(Profile::OpenClaw, true);
        assert!(cmd.contains("cmd.exe /d /c 'openclaw.cmd sessions --all-agents --active 1440 --limit 101 --json 2>nul'"));
        assert!(cmd.contains("if($LASTEXITCODE -ne 0)") && cmd.contains("ConvertFrom-Json"));
        assert!(!cmd.contains("2>$null"));
    }

    #[test]
    fn activity_requires_complete_bounded_groups() {
        let entry = "activity|cron|4|1700000000|closed\n";
        let parse = |s: &str, p| activity(s, p, 1700000000000);
        let ok = format!("{entry}activity-end|0");
        assert_eq!(parse(&ok, Profile::Hermes).unwrap().groups[0].count, 4);
        assert!(parse(&ok, Profile::OpenClaw).is_err());
        for bad in [
            entry.into(),
            format!("{entry}{ok}"),
            format!("{ok}\n{entry}"),
            ok.replace("closed", "untrusted"),
            ok.replace("1700000000", "1600000000"),
        ] {
            assert!(parse(&bad, Profile::Hermes).is_err());
        }
        assert!(
            parse(
                &ok.replace("closed", "running").replace("|4|", "|101|"),
                Profile::OpenClaw
            )
            .is_err()
        );
    }
}
