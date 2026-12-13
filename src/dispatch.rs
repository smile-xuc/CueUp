use crate::{
    config::{self, Profile, Target},
    journal,
    process::ssh,
};
use anyhow::{Result, bail, ensure};
use serde_json::{Value, json};
use std::io::IsTerminal;
use uuid::Uuid;

fn target<'a>(rows: &'a [Target], id: &str) -> Result<&'a Target> {
    rows.iter()
        .find(|d| d.id == id && d.agent())
        .ok_or_else(|| anyhow::anyhow!("target"))
}
pub async fn check(id: &str) -> Result<Value> {
    let rows = config::load()?;
    let d = target(&rows, id)?;
    let (cmd, flags) = if d.profile == Profile::Hermes {
        (
            "~/.local/bin/hermes chat --help",
            ["--query-file", "--oneshot", "--quiet"],
        )
    } else {
        (
            "openclaw.cmd agent --help",
            ["--session-key", "--message-file", "--json"],
        )
    };
    let raw = ssh(d, cmd, &[], 22, 1048576).await?;
    let help = std::str::from_utf8(&raw)?;
    let supported = flags.iter().all(|flag| {
        help.split_whitespace()
            .any(|s| s.trim_end_matches(',') == *flag)
    });
    Ok(json!({"id":id,"profile":d.profile,"enabled":d.dispatch==Some(true),"supported":supported}))
}
struct Plan<'a> {
    device: &'a Target,
    project: Option<&'a str>,
    send: bool,
}
fn parse<'a>(rows: &'a [Target], args: &[&'a str]) -> Result<Plan<'a>> {
    let [action, id, opts @ ..] = args else {
        bail!("arguments")
    };
    let (send, options) = match (*action, opts) {
        ("plan", options) => (false, options),
        ("send", [options @ .., "--confirm"]) => (true, options),
        _ => bail!("confirmation"),
    };
    let project = match options {
        [] => None,
        ["--project", value] if journal::allowed(value) => Some(*value),
        _ => bail!("project"),
    };
    let device = target(rows, id)?;
    ensure!(!send || device.dispatch == Some(true));
    Ok(Plan {
        device,
        project,
        send,
    })
}
fn request(profile: Profile) -> String {
    if profile == Profile::Hermes {
        "~/.local/bin/hermes chat --query-file - --oneshot --quiet".into()
    } else {
        format!(
            "openclaw.cmd agent --session-key agent:main:cueup-{} --message-file - --json",
            Uuid::new_v4()
        )
    }
}
fn reply(profile: Profile, bytes: &[u8]) -> Result<String> {
    let text = if profile == Profile::Hermes {
        std::str::from_utf8(bytes)?.trim().to_owned()
    } else {
        let data: Value = serde_json::from_slice(bytes)?;
        ensure!(data.get("status").is_none_or(|s| s == "ok"));
        let rows = data
            .pointer("/result/payloads")
            .or_else(|| data.get("payloads"))
            .and_then(Value::as_array)
            .ok_or_else(|| anyhow::anyhow!("empty result"))?;
        rows.iter()
            .filter_map(|p| p.get("text")?.as_str())
            .collect::<Vec<_>>()
            .join("\n")
            .trim()
            .into()
    };
    ensure!(!text.is_empty());
    Ok(text)
}
pub async fn execute(args: &[&str]) -> Result<Value> {
    let rows = config::load()?;
    let Plan {
        device: d,
        project,
        send,
    } = parse(&rows, args)?;
    if !send {
        let mut plan = json!({"id":d.id,"profile":d.profile,"enabled":d.dispatch==Some(true)});
        if let Some(name) = project {
            plan["project"] = json!(name);
        }
        return Ok(plan);
    }
    ensure!(!std::io::stdin().is_terminal());
    let data = crate::input(8192)?;
    let task = std::str::from_utf8(&data)?.trim();
    ensure!(!task.is_empty() && !task.contains('\0'));
    let id = Uuid::new_v4().simple().to_string();
    let cmd = request(d.profile);
    journal::record(&id, &d.id, "start", project)?;
    let result = ssh(d, &cmd, task.as_bytes(), 300, 1048576)
        .await
        .and_then(|b| reply(d.profile, &b));
    journal::record(
        &id,
        &d.id,
        if result.is_ok() { "reply" } else { "unknown" },
        None,
    )?;
    Ok(json!({"id":d.id,"profile":d.profile,"receipt":id,"reply":result?}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_explicit_one_shot_requests() {
        let rows = config::parse(
            br#"[{"name":"Lab","id":"lab","profile":"hermes","alias":"test","dispatch":true},
          {"name":"PC","id":"pc","profile":"openclaw","alias":"test-pc"},
          {"name":"House","id":"home","profile":"homeassistant","address":"10.0.0.42"}]"#,
        )
        .unwrap();
        assert!(!parse(&rows, &["plan", "pc"]).unwrap().send);
        for args in [
            &["send", "pc", "--confirm"][..],
            &["plan", "home"],
            &["send", "home", "--confirm"],
            &["send", "lab"],
            &["plan", "lab", "--confirm"],
            &["send", "lab", "--project", "bad;name", "--confirm"],
        ] {
            assert!(parse(&rows, args).is_err());
        }
        assert!(
            parse(&rows, &["send", "lab", "--project", "Weekly", "--confirm"])
                .unwrap()
                .send
        );
        assert_ne!(request(Profile::OpenClaw), request(Profile::OpenClaw));
        assert!(request(Profile::Hermes).contains("--query-file -"));
        assert_eq!(
            reply(
                Profile::OpenClaw,
                br#"{"result":{"payloads":[{"text":"ok","metadata":"private"}]}}"#
            )
            .unwrap(),
            "ok"
        );
        assert!(
            reply(
                Profile::OpenClaw,
                br#"{"status":"failed","payloads":[{"text":"ignored"}]}"#
            )
            .is_err()
        );
    }
}
