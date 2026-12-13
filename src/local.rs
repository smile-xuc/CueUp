//! Management-machine schedules. No job instructions, plist arguments or raw parse
//! errors cross the boundary into the public snapshot.
use crate::{
    config::Target,
    model::{Group, Job, safe_title},
    process,
};
use anyhow::{Result, ensure};
use chrono::{DateTime, Datelike, Days, Local, SecondsFormat, TimeZone, Utc};
use serde::Deserialize;
use std::{
    collections::{BTreeMap, HashMap},
    env,
    fs::{self, OpenOptions},
    io::Read,
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
};
use tokio::{process::Command, task::spawn_blocking};

fn read_file(path: &Path) -> Result<Vec<u8>> {
    const LIMIT: u64 = 1024 * 1024;
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    let metadata = file.metadata()?;
    ensure!(metadata.is_file() && metadata.len() <= LIMIT);
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    file.take(LIMIT + 1).read_to_end(&mut bytes)?;
    ensure!(bytes.len() as u64 <= LIMIT);
    Ok(bytes)
}

// Only estimate unambiguous daily and weekly wall-clock rules. Unsupported
// recurrences and ambiguous/nonexistent daylight-saving times stay unknown.
fn calendar<T: TimeZone>(rule: &str, now: &DateTime<T>) -> Option<(String, String)> {
    let mut fields = HashMap::new();
    for part in rule.strip_prefix("RRULE:").unwrap_or(rule).split(';') {
        let (key, value) = part.split_once('=')?;
        if fields.insert(key, value).is_some() {
            return None;
        }
    }
    if fields.remove("BYSECOND").unwrap_or("0") != "0"
        || fields.remove("INTERVAL").unwrap_or("1") != "1"
    {
        return None;
    }
    let hour = fields.remove("BYHOUR")?.parse().ok()?;
    let minute = fields.remove("BYMINUTE").unwrap_or("0").parse().ok()?;
    let days = match fields.remove("FREQ")? {
        "DAILY" => vec![],
        "WEEKLY" => fields
            .remove("BYDAY")?
            .split(',')
            .map(|day| {
                ["SU", "MO", "TU", "WE", "TH", "FR", "SA"]
                    .iter()
                    .position(|&name| name == day)
            })
            .collect::<Option<Vec<_>>>()?,
        _ => return None,
    };
    if !fields.is_empty() {
        return None;
    }
    for offset in 0..=7 {
        let date = now.date_naive().checked_add_days(Days::new(offset))?;
        if !days.is_empty() && !days.contains(&(date.weekday().num_days_from_sunday() as usize)) {
            continue;
        }
        let wall = date.and_hms_opt(hour, minute, 0)?;
        let next = now.timezone().from_local_datetime(&wall).single()?;
        if &next > now {
            let marker = if days.is_empty() {
                "*".into()
            } else {
                days.iter()
                    .map(usize::to_string)
                    .collect::<Vec<_>>()
                    .join(",")
            };
            return Some((
                format!("cron {minute} {hour} * * {marker}"),
                next.with_timezone(&Utc)
                    .to_rfc3339_opts(SecondsFormat::Secs, true),
            ));
        }
    }
    None
}

#[derive(Deserialize)]
struct Automation {
    target_thread_id: Option<toml::Value>,
    prompt: Option<toml::Value>,
    cwds: Option<toml::Value>,
    name: Option<String>,
    status: Option<String>,
    rrule: Option<String>,
}
fn codex_job(bytes: &[u8], now: &DateTime<Local>) -> Result<Job> {
    let row: Automation = toml::from_str(std::str::from_utf8(bytes)?)?;
    let mode = match row.status.as_deref() {
        Some("ACTIVE") => "enabled",
        Some("PAUSED") => "paused",
        Some("FINISHED") => "complete",
        _ => "unknown",
    };
    let title = row
        .name
        .as_deref()
        .filter(|s| safe_title(s))
        .map(str::trim)
        .unwrap_or("名称已隐藏");
    let mut job = Job::unknown(title);
    // Only emit categorical migration checks. Never include instructions or paths.
    if row
        .target_thread_id
        .as_ref()
        .and_then(|v| v.as_str())
        .is_some_and(|v| !v.is_empty())
    {
        job.needs.push("thread".into());
    }
    let prompt = row.prompt.as_ref().and_then(|v| v.as_str()).unwrap_or("");
    if row
        .cwds
        .as_ref()
        .and_then(|v| v.as_array())
        .is_some_and(|dirs| !dirs.is_empty())
        || ["/Volumes/", "/Users/", "~/"]
            .iter()
            .any(|path| prompt.contains(path))
    {
        job.needs.push("workspace".into());
    }
    if prompt.to_ascii_lowercase().contains("ssh") {
        job.needs.push("ssh".into());
    }
    job.mode = mode.into();
    if let Some((rate, next)) = row.rrule.as_deref().and_then(|s| calendar(s, now)) {
        job.rate = rate;
        if mode == "enabled" {
            job.next_at = Some(next);
        }
    }
    Ok(job)
}
fn codex(home: &Path) -> Result<Vec<Job>> {
    let root = env::var_os("CODEX_HOME")
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(".codex"));
    ensure!(root.is_absolute());
    let mut paths = vec![];
    for entry in fs::read_dir(root.join("automations"))? {
        let entry = entry?;
        if !entry.file_type()?.is_dir() {
            continue;
        }
        let path = entry.path().join("automation.toml");
        if path.try_exists()? {
            ensure!(paths.len() < 300);
            paths.push(path);
        }
    }
    paths.sort();
    let now = Local::now();
    paths
        .iter()
        .map(|path| codex_job(&read_file(path)?, &now))
        .collect()
}

#[derive(Deserialize)]
struct Agent {
    #[serde(rename = "WorkingDirectory")]
    directory: Option<String>,
    #[serde(rename = "Label")]
    label: String,
    #[serde(rename = "StartInterval")]
    interval: Option<u32>,
}
fn agent_jobs(
    labels: &BTreeMap<String, String>,
    agents: impl Iterator<Item = Agent>,
    loaded: &str,
) -> Vec<Job> {
    let mut jobs: BTreeMap<_, _> = labels
        .iter()
        .map(|(key, title)| (key, Job::unknown(title)))
        .collect();
    let mut statuses = HashMap::new();
    for line in loaded.lines() {
        let mut parts = line.split_whitespace();
        if let (Some(pid), Some(code), Some(label)) = (parts.next(), parts.next(), parts.next())
            && labels.contains_key(label)
        {
            statuses.insert(label, (pid, code));
        }
    }
    for agent in agents {
        let Some(job) = jobs.get_mut(&agent.label) else {
            continue;
        };
        job.needs.push("launchd".into());
        if agent.directory.is_some() {
            job.needs.push("directory".into());
        }
        if let Some(seconds @ 1..=999_999_999) = agent.interval {
            job.rate = format!("every {seconds}");
        }
        if let Some(&(pid, code)) = statuses.get(agent.label.as_str()) {
            job.mode = "enabled".into();
            job.result = if pid.parse::<u32>().is_ok() {
                "running"
            } else if !matches!(code, "-" | "0") {
                "error"
            } else {
                "unknown"
            }
            .into();
        }
    }
    jobs.into_values().collect()
}

async fn launchd(home: PathBuf, labels: BTreeMap<String, String>) -> Result<Vec<Job>> {
    let mut cmd = Command::new("/bin/launchctl");
    cmd.arg("list");
    let loaded = process::run(cmd, b"", 3, 1024 * 1024).await?;
    spawn_blocking(move || {
        let entries = fs::read_dir(home.join("Library/LaunchAgents"))?;
        let agents = entries.filter_map(|entry| {
            let path = entry.ok()?.path();
            if path.extension()? != "plist" {
                return None;
            }
            plist::from_bytes::<Agent>(&read_file(&path).ok()?).ok()
        });
        Ok(agent_jobs(
            &labels,
            agents,
            &String::from_utf8_lossy(&loaded),
        ))
    })
    .await?
}

pub async fn schedules(row: &Target) -> Vec<Group> {
    let Some(home) = env::var_os("HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
    else {
        return vec![];
    };
    let (codex, launchd) = tokio::join!(
        async {
            if row.schedules != Some(true) {
                return None;
            }
            let dir = home.clone();
            let jobs = spawn_blocking(move || codex(&dir))
                .await
                .ok()
                .and_then(Result::ok);
            Some(Group::observed("codex", jobs))
        },
        async {
            let labels = row.launch_agents.clone()?;
            Some(Group::observed(
                "launchd",
                launchd(home.clone(), labels).await.ok(),
            ))
        }
    );
    codex.into_iter().chain(launchd).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn estimates_only_supported_recurrences_in_local_wall_time() {
        let at = DateTime::parse_from_rfc3339("2026-01-05T10:00:00+08:00").unwrap();
        for (rule, rate, next) in [
            (
                "FREQ=DAILY;BYHOUR=9;BYMINUTE=5",
                "cron 5 9 * * *",
                "2026-01-06T01:05:00Z",
            ),
            (
                "RRULE:FREQ=WEEKLY;BYDAY=MO;BYHOUR=10;BYMINUTE=0",
                "cron 0 10 * * 1",
                "2026-01-12T02:00:00Z",
            ),
            (
                "FREQ=WEEKLY;BYDAY=SU,MO;BYHOUR=10;BYMINUTE=1",
                "cron 1 10 * * 0,1",
                "2026-01-05T02:01:00Z",
            ),
            (
                "FREQ=DAILY;INTERVAL=1;BYHOUR=0;BYSECOND=0",
                "cron 0 0 * * *",
                "2026-01-05T16:00:00Z",
            ),
        ] {
            assert_eq!(calendar(rule, &at), Some((rate.into(), next.into())));
        }
        for rule in [
            "FREQ=DAILY;BYHOUR=25",
            "FREQ=DAILY;BYHOUR=9;BYHOUR=8",
            "FREQ=MONTHLY;BYHOUR=9",
            "FREQ=DAILY;INTERVAL=2;BYHOUR=9",
            "FREQ=WEEKLY;BYDAY=XX;BYHOUR=9",
            "FREQ=DAILY;BYHOUR=9;COUNT=3",
        ] {
            assert!(calendar(rule, &at).is_none());
        }
    }
    #[test]
    fn never_expose_automation_instructions_or_infer_a_success() {
        let raw = r#"name="每周例会"
status="ACTIVE"
rrule="FREQ=DAILY;BYHOUR=9"
prompt="private content"
cwds=["private folder"]"#;
        for (status, mode) in [
            ("ACTIVE", "enabled"),
            ("PAUSED", "paused"),
            ("FINISHED", "complete"),
            ("UNSUPPORTED", "unknown"),
        ] {
            let job = codex_job(raw.replace("ACTIVE", status).as_bytes(), &Local::now()).unwrap();
            assert_eq!(job.title, "每周例会");
            assert_eq!(job.mode, mode);
            assert_eq!(job.result, "unknown");
            assert_eq!(job.next_at.is_some(), mode == "enabled");
            assert!(!serde_json::to_string(&job).unwrap().contains("private"));
            assert!(!Group::observed("codex", Some(vec![job])).stale);
        }
        let hidden = codex_job(br#"name="https://example.org""#, &Local::now()).unwrap();
        assert_eq!(hidden.title, "名称已隐藏");
        assert!(codex_job(b"invalid toml", &Local::now()).is_err());
        assert!(Group::observed("codex", None).stale);
        assert!(!Group::observed("codex", Some(vec![])).stale);
    }
    #[test]
    fn both_plist_formats_respect_selected_services_and_states() {
        let labels = BTreeMap::from([
            ("org.example.a".into(), "Index".into()),
            ("org.example.b".into(), "Sync".into()),
            ("org.example.c".into(), "Other".into()),
        ]);
        let values=["a","b","unselected"].map(|key|json!({"Label":format!("org.example.{key}"),"StartInterval":90,"ProgramArguments":["sensitive"]}));
        for binary in [false, true] {
            let agents = values.iter().map(|data| {
                let mut bytes = vec![];
                if binary {
                    plist::to_writer_binary(&mut bytes, data).unwrap();
                } else {
                    plist::to_writer_xml(&mut bytes, data).unwrap();
                }
                plist::from_bytes(&bytes).unwrap()
            });
            let jobs = agent_jobs(
                &labels,
                agents,
                "17\t0\torg.example.a\n-\t3\torg.example.b\n-\t0\torg.example.unselected",
            );
            assert_eq!(jobs.len(), 3);
            assert_eq!(jobs[0].title, "Index");
            assert_eq!(jobs[0].rate, "every 90");
            assert_eq!(jobs[0].result, "running");
            assert_eq!(jobs[1].result, "error");
            assert_eq!(jobs[2].mode, "unknown");
            let json = serde_json::to_string(&jobs).unwrap();
            assert!(!json.contains("sensitive") && !json.contains("org.example"));
        }
    }
}
