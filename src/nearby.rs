//! Foreground browsing yields hints only. Enrollment uses an existing strictly
//! authenticated alias in the local CLI. A broadcast never becomes a target.
use crate::{
    config::{self, Profile, Target},
    equipment,
    model::{self, id},
    store,
};
use anyhow::{Result, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::BTreeSet, process::Stdio, time::Duration};
use tokio::{io::AsyncReadExt, process::Command, time::timeout};

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Link {
    identity: String,
    entry: Value,
}
const PAIRS: &str = "paired.json";
pub fn extend(rows: &mut Vec<Target>) -> Result<()> {
    let links: Vec<Link> = store::read(PAIRS)?;
    for l in links {
        let mut r = validate(&l)?;
        ensure!(
            rows.len() < 12
                && !rows.iter().any(|d| d.id == r.id
                    || d.alias == r.alias
                    || d.linked.as_ref() == Some(&l.identity))
        );
        r.linked = Some(l.identity);
        rows.push(r);
    }
    Ok(())
}
fn validate(l: &Link) -> Result<Target> {
    let r = config::parse(&serde_json::to_vec(&[&l.entry])?)?.remove(0);
    ensure!(l.identity.len() == 64 && l.identity.bytes().all(|c| c.is_ascii_hexdigit()));
    ensure!(
        r.alias.is_some()
            && r.dispatch.is_none()
            && r.observe.is_none()
            && r.schedules.is_none()
            && r.launch_agents.is_none()
            && r.capabilities == Some(true)
            && !r.lan_inference
            && r.bots.is_empty()
    );
    Ok(r)
}
pub async fn trusted(r: &Target) -> bool {
    let Some(fingerprint) = &r.linked else {
        return true;
    };
    let Ok(links) = store::read::<Vec<Link>>(PAIRS) else {
        return false;
    };
    links
        .iter()
        .any(|l| l.identity == *fingerprint && l.entry["id"] == r.id)
        && equipment::identity(r).await.as_ref().ok() == Some(fingerprint)
}
fn enroll(links: &mut Vec<Link>, l: Link) -> Result<()> {
    let r = validate(&l)?;
    ensure!(
        !links.iter().any(|p| p.identity == l.identity
            || p.entry["id"] == r.id
            || p.entry["alias"] == l.entry["alias"]),
        "duplicate"
    );
    links.push(l);
    Ok(())
}
pub async fn pair(args: &[&str]) -> Result<Value> {
    match args {
        ["remove", key, "--confirm"] if id(key) => {
            store::edit(PAIRS, |links: &mut Vec<Link>| {
                let n = links.len();
                links.retain(|l| l.entry["id"] != *key);
                ensure!(links.len() < n);
                Ok(())
            })?;
            Ok(json!({"revoked":key,"restart":true}))
        }
        [key, profile, alias, name, "--confirm"] => {
            let current = config::load()?;
            ensure!(
                current.len() < 12
                    && model::safe_title(name)
                    && !current
                        .iter()
                        .any(|d| d.id == *key || d.alias.as_deref() == Some(alias))
            );
            let entry =
                json!({"id":key,"profile":profile,"alias":alias,"name":name,"capabilities":true});
            let mut link = Link {
                entry,
                identity: "0".repeat(64),
            };
            let r = validate(&link)?;
            link.identity = equipment::identity(&r).await?;
            let fact = equipment::probe(&r).await?;
            ensure!(matches!(
                (r.profile, fact.os.as_str()),
                (Profile::Hermes, "macOS")
                    | (Profile::Linux, "Linux")
                    | (Profile::OpenClaw, "Windows")
            ));
            store::edit(PAIRS, |links: &mut Vec<Link>| {
                let base_count = current.iter().filter(|item| item.linked.is_none()).count();
                ensure!(base_count + links.len() < 12);
                enroll(links, link)
            })?;
            Ok(json!({"paired":key,"role":"observer","restart":true}))
        }
        _ => bail!("arguments"),
    }
}
fn hints(raw: &str, service: &str) -> Vec<String> {
    let mut values = BTreeSet::new();
    for line in raw.lines().take(300) {
        let name = if line.starts_with('+') {
            let cols: Vec<_> = line.split(';').collect();
            if cols.len() < 6 || cols[4] != service {
                continue;
            }
            cols[3].trim()
        } else {
            let cols: Vec<_> = line.split_whitespace().collect();
            if cols.len() < 7 || cols[1] != "Add" || cols[5].trim_end_matches('.') != service {
                continue;
            }
            let Some((_, name)) = line.split_once(service) else {
                continue;
            };
            name.trim_start_matches('.').trim()
        };
        if model::safe_title(name)
            && model::text(name, 42)
            && name
                .chars()
                .all(|c| c.is_alphanumeric() || " -_()".contains(c))
        {
            values.insert(name.to_owned());
        }
    }
    values.into_iter().take(24).collect()
}
async fn browse(service: &str) -> Result<Vec<String>> {
    let mut command = if cfg!(target_os = "macos") {
        let mut c = Command::new("/usr/bin/dns-sd");
        c.args(["-B", service, "local."]);
        c
    } else {
        let mut c = Command::new("/usr/bin/avahi-browse");
        c.args(["-pt", service]);
        c
    };
    let mut child = command
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()?;
    let mut bytes = Vec::new();
    let mut out = child.stdout.take().unwrap().take(32768);
    match timeout(Duration::from_millis(2400), out.read_to_end(&mut bytes)).await {
        Ok(n) => {
            ensure!(n? < 32768 && child.wait().await?.success());
        }
        Err(_) => {
            let _ = child.kill().await;
        }
    }
    Ok(hints(&String::from_utf8_lossy(&bytes), service))
}
pub async fn discover() -> Value {
    let (ssh, ha) = tokio::join!(browse("_ssh._tcp"), browse("_home-assistant._tcp"));
    json!({"computers":ssh.as_ref().ok(),"services":ha.as_ref().ok(),"partial":ssh.is_err()||ha.is_err()})
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn broadcast_never_confers_identity() {
        let rows = "10:01 Add 2 4 local. _ssh._tcp. Lab\n10:01 Add 3 5 local. _ssh._tcp. Lab\n+;eth0;IPv4;Lab;_ssh._tcp;local\n+;eth0;IPv4;<script>;_ssh._tcp;local";
        assert_eq!(hints(rows, "_ssh._tcp"), vec!["Lab"]);
        let mut links = vec![];
        let sample = |k: &str| Link {
            entry: json!({"id":k,"name":"Lab","alias":k,"capabilities":true,"profile":"linux"}),
            identity: "a".repeat(64),
        };
        enroll(&mut links, sample("one")).unwrap();
        assert!(enroll(&mut links, sample("two")).is_err());
        let mut forged = sample("three");
        forged.entry["dispatch"] = json!(true);
        forged.entry["profile"] = json!("hermes");
        assert!(validate(&forged).is_err());
    }
}
