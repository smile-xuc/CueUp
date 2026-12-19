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
    let has_flag = |flag: &str| {
        help.split_whitespace()
            .any(|s| s.trim_end_matches(',') == flag)
    };
    let supported = flags.into_iter().all(has_flag);
    let sessions = supported
        && (d.profile != Profile::Hermes
            || (has_flag("--continue") && has_flag("--create-if-missing")));
    Ok(
        json!({"id":id,"profile":d.profile,"enabled":d.dispatch==Some(true),"supported":supported,"sessions":sessions}),
    )
}
struct Plan<'a> {
    bot: Option<&'a str>,
    device: &'a Target,
    project: Option<&'a str>,
    send: bool,
}
pub(crate) fn approved<'a>(rows: &'a [Target], id: &str, bot: &str) -> Result<&'a Target> {
    let device = target(rows, id)?;
    ensure!(device.dispatch == Some(true));
    let local = bot
        .strip_prefix("cu-")
        .is_some_and(|s| s.len() == 16 && s.bytes().all(|b| b.is_ascii_hexdigit()));
    ensure!(
        crate::model::bot_id(bot)
            && (bot == "main"
                || local
                || device
                    .bots
                    .iter()
                    .any(|b| b.id == bot && b.engine == "native"))
    );
    Ok(device)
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
    let device = target(rows, id)?;
    let (mut project, mut bot) = (None, None);
    for pair in options.chunks(2) {
        match pair {
            ["--project", value] if project.is_none() && journal::allowed(value) => {
                project = Some(*value)
            }
            ["--bot", key] if bot.is_none() && crate::model::bot_id(key) => {
                // UI tags identify a receipt only. They cannot change the approved adapter.
                let local = key
                    .strip_prefix("cu-")
                    .is_some_and(|s| s.len() == 16 && s.bytes().all(|c| c.is_ascii_hexdigit()));
                ensure!(
                    *key == "main"
                        || local
                        || device
                            .bots
                            .iter()
                            .any(|b| b.id == *key && b.engine == "native")
                );
                bot = Some(*key);
            }
            _ => bail!("options"),
        }
    }
    ensure!(!send || device.dispatch == Some(true));
    Ok(Plan {
        bot,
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
pub(crate) fn reply(profile: Profile, bytes: &[u8]) -> Result<String> {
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
    ensure!(args[0] != "send" || args.last() == Some(&"--confirm"));
    let (options, base) = crate::guard::Options::parse(args)?;
    let Plan {
        bot,
        device: d,
        project,
        send,
    } = parse(&rows, &base)?;
    if !send {
        let r = options.request(d, &Uuid::new_v4().simple().to_string(), 1)?;
        let mut plan = json!({"coordination":crate::guard::preview(&[r])?,"id":d.id,"profile":d.profile,"enabled":d.dispatch==Some(true)});
        if let Some(name) = project {
            plan["project"] = json!(name);
        }
        if let Some(key) = bot {
            plan["bot"] = json!(key);
        }
        return Ok(plan);
    }
    ensure!(!std::io::stdin().is_terminal());
    let data = crate::input(8192)?;
    let task = std::str::from_utf8(&data)?.trim();
    ensure!(!task.is_empty() && !task.contains('\0'));
    let id = Uuid::new_v4().simple().to_string();
    let cmd = request(d.profile);
    let r = options.request(d, &id, 1)?;
    let lease = crate::guard::acquire(std::slice::from_ref(&r))
        .await?
        .remove(0);
    let result = lease
        .run(r.resource.starts_with("write-"), async {
            journal::record(&id, &d.id, "start", project, bot)?;
            ssh(d, &cmd, task.as_bytes(), 300, 1048576)
                .await
                .and_then(|b| reply(d.profile, &b))
        })
        .await;
    journal::record(
        &id,
        &d.id,
        if result.is_ok() { "reply" } else { "unknown" },
        None,
        None,
    )?;
    let mut output = json!({"id":d.id,"profile":d.profile,"receipt":id,"reply":result?});
    if let Some(key) = bot {
        output["bot"] = json!(key);
    }
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bot_labels_preserve_target_and_confirmation_boundaries() {
        let rows = config::parse(br#"[{"id":"worker","profile":"hermes","name":"Work","alias":"lab","dispatch":true,"bots":[{"id":"qa","name":"Review","role":"Testing","engine":"native","avatar":3},{"id":"extra","name":"Extra","role":"Writing","engine":"claude","avatar":2}]}]"#).unwrap();
        for name in ["main", "qa", "cu-abcdefabcdefabcd"] {
            let planned = parse(
                &rows,
                &["plan", "worker", "--project", "Test", "--bot", name],
            )
            .unwrap();
            assert_eq!(planned.bot, Some(name));
            assert!(!planned.send);
            assert!(parse(&rows, &["send", "worker", "--bot", name]).is_err());
            assert!(
                parse(&rows, &["send", "worker", "--bot", name, "--confirm"])
                    .unwrap()
                    .send
            );
        }
        for key in ["missing", "extra", "bad key", "cu-a", "--confirm"] {
            assert!(parse(&rows, &["plan", "worker", "--bot", key]).is_err());
        }
        assert!(parse(&rows, &["plan", "worker", "--bot", "main", "--bot", "qa"]).is_err());
    }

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
