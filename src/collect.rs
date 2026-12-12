use crate::{
    config::{Profile, Target},
    model::*,
    process::{run, ssh},
    projects::{self, Project},
};
use anyhow::{Result, ensure};
use futures_util::future::join_all;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{env, os::unix::fs::PermissionsExt};
use tokio::process::Command;

const HERMES: &str = r#"if launchctl list | awk '$3 == "ai.hermes.gateway" && $1 ~ /^[0-9]+$/ {ok=1} END {exit !ok}'; then echo crew:process; else echo crew:unknown; fi
if test -f "$HOME/.hermes/state.db"; then sqlite3 -readonly "$HOME/.hermes/state.db" "SELECT count(*) FROM sessions WHERE started_at BETWEEN unixepoch()-86400 AND unixepoch();" 2>/dev/null || true; fi"#;
// Keep the same exact loopback listener test without loading the NetTCPIP module.
const WINDOWS: &str = r#"$ready=$false; try { $ready=[bool]([System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() | Where-Object { $_.Address.Equals([System.Net.IPAddress]::Loopback) -and $_.Port -eq 18789 }) } catch {}; if ($ready) { Write-Output crew:listener } else { Write-Output crew:unknown }"#;
const LINUX: &str = "if mise which codex >/dev/null 2>&1 || command -v codex >/dev/null 2>&1; then echo crew:cli; else echo crew:unknown; fi";

fn probe(profile: Profile, observe: bool) -> String {
    match profile {
        Profile::Hermes if observe => format!(
            r#"{HERMES}
if test -f "$HOME/.hermes/state.db"; then
sqlite3 -batch -bail -noheader -separator '|' -readonly "$HOME/.hermes/state.db" "{}" 2>/dev/null || true
fi"#,
            include_str!("probes/hermes.sql")
        ),
        Profile::Hermes => HERMES.into(),
        Profile::OpenClaw => {
            let extra = if observe {
                format!(
                    "; {}",
                    include_str!("probes/windows.ps1")
                        .split_whitespace()
                        .collect::<Vec<_>>()
                        .join(" ")
                )
            } else {
                String::new()
            };
            format!(r#"powershell -NoProfile -NonInteractive -Command "{WINDOWS}{extra}""#)
        }
        Profile::Linux => LINUX.into(),
        Profile::Local => unreachable!(),
    }
}
fn activity(raw: &str, profile: Profile, at: i64) -> Result<Activity> {
    let mut groups = vec![];
    let mut end = None;
    for line in raw.lines() {
        if let Some(flag) = line.strip_prefix("activity-end|") {
            ensure!(end.is_none() && matches!(flag, "0" | "1"));
            end = Some(flag == "1");
        } else if let Some(data) = line.strip_prefix("activity|") {
            let fields = data.split('|').collect::<Vec<_>>();
            let [channel, count, time, signal] = fields[..] else {
                anyhow::bail!("invalid activity")
            };
            ensure!(
                end.is_none()
                    && groups.len() < 5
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
            groups.push(Channel {
                channel: channel.into(),
                count: count.parse()?,
                last_at: iso(ms),
                signal: signal.into(),
            });
        }
    }
    let a = Activity {
        groups,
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
async fn check(row: &Target) -> Device {
    let mut d = row.device();
    if row.profile == Profile::Local {
        d.link = "local".into();
        if env::split_paths(&env::var_os("PATH").unwrap_or_default()).any(|dir| {
            dir.is_absolute()
                && dir
                    .join("codex")
                    .metadata()
                    .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
        }) {
            d.check = "cli".into();
        }
        return d;
    }
    let observe = row.observe == Some(true);
    let name = match row.profile {
        Profile::Hermes => "process",
        Profile::OpenClaw => "listener",
        _ => "cli",
    };
    let command = probe(row.profile, observe);
    let Ok(out) = ssh(row, &command, &[], if observe { 22 } else { 12 }, 8192).await else {
        return d;
    };
    d.link = "reachable".into();
    let raw = String::from_utf8_lossy(&out);
    let marker = format!("crew:{name}");
    if raw.lines().any(|s| s == marker) {
        d.check = name.into()
    }
    if row.profile == Profile::Hermes {
        let mut lines = raw.lines();
        if lines.any(|s| s == marker || s == "crew:unknown")
            && let Some(n) = lines.next()
            && n.len() <= 9
            && n.bytes().all(|c| c.is_ascii_digit())
        {
            d.sessions = n.parse().ok();
        }
    }
    if observe {
        d.activity = Some(activity(&raw, row.profile, now()).ok());
    }
    d
}

fn digest(s: &str) -> String {
    use std::fmt::Write;
    let mut hex = String::with_capacity(64);
    for byte in Sha256::digest(s.as_bytes()) {
        write!(hex, "{byte:02x}").unwrap();
    }
    hex
}
fn read_group(row: &Target, source: &str, value: &Value) -> Result<Vec<Job>> {
    if source != "launchd" {
        return Ok(serde_json::from_value(value.clone())?);
    }
    ensure!(value.is_object());
    let mut result = vec![];
    for (label, title) in row.launch_agents.as_ref().unwrap() {
        let mut job: Job = if let Some(data) = value.get(digest(label)) {
            serde_json::from_value(data.clone())?
        } else {
            Job {
                title: String::new(),
                mode: "unknown".into(),
                rate: "custom".into(),
                result: "unknown".into(),
                last_at: None,
                next_at: None,
            }
        };
        job.title = title.clone();
        result.push(job)
    }
    Ok(result)
}
async fn schedules(row: &Target) -> Vec<Group> {
    let mut sources = vec![];
    if row.schedules == Some(true) {
        sources.push(match row.profile {
            Profile::Local => "codex",
            Profile::Hermes => "hermes",
            Profile::OpenClaw => "openclaw",
            Profile::Linux => unreachable!(),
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
    let response = if row.profile == Profile::Local {
        let mut cmd = Command::new("python3");
        cmd.args(["-I", "-B", "-"]).args(&sources);
        run(cmd, code.as_bytes(), 22, 262144).await
    } else {
        let python = if row.profile == Profile::OpenClaw {
            "python"
        } else {
            "python3"
        };
        let command = format!("{python} -I -B - {}", sources.join(" "));
        ssh(row, &command, code.as_bytes(), 22, 262144).await
    };
    let data: Value = response
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    let at = iso(now());
    sources
        .into_iter()
        .map(|source| {
            let jobs = read_group(row, source, &data[source]).ok();
            let mut group = Group {
                source: source.into(),
                as_of: at.clone(),
                stale: jobs.is_none(),
                jobs,
            };
            if group.validate().is_err() {
                group.jobs = None;
                group.stale = true;
            }
            group
        })
        .collect()
}

pub async fn scan(rows: &[Target], projects: &[Project]) -> Result<Snapshot> {
    let devices = join_all(rows.iter().map(|row| async move {
        let (mut d, groups) = tokio::join!(check(row), schedules(row));
        d.schedules = groups;
        d
    }));
    let (devices, runs) = tokio::join!(devices, projects::collect(rows, projects));
    let mut db = Snapshot {
        schema: 1,
        captured_at: iso(now()),
        devices,
        runs,
    };
    db.validate()?;
    db.normalize();
    Ok(db)
}

#[cfg(test)]
mod tests {
    use super::*;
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
