//! Project readers are supplied only by a trusted launcher at compile time.
use crate::{
    config::{Profile, Target, directory},
    model::{Metrics, Run, TTL, now, stamp},
    process::ssh,
};
use anyhow::{Result, ensure};
use futures_util::future::join_all;
use tokio::{fs::File, io::AsyncReadExt};

pub struct Project {
    pub id: &'static str,
    pub project: &'static str,
    pub title: &'static str,
    pub device: &'static str,
    pub evidence: Option<&'static str>,
    pub reader: Reader,
}
pub enum Reader {
    LocalJson(&'static str),
    WorkerPython {
        profile: Profile,
        alias: &'static str,
        script: &'static str,
    },
}
impl Project {
    fn target<'a>(&self, rows: &'a [Target]) -> Option<&'a Target> {
        rows.iter().find(|d| {
            d.id == self.device
                && match self.reader {
                    Reader::LocalJson(_) => true,
                    Reader::WorkerPython { profile, alias, .. } => {
                        d.profile == profile && d.alias.as_deref() == Some(alias) && d.agent()
                    }
                }
        })
    }
    async fn metrics(&self, target: &Target) -> Result<(Metrics, &'static str)> {
        let data = match self.reader {
            Reader::LocalJson(file) => {
                ensure!(
                    std::path::Path::new(file)
                        .file_name()
                        .is_some_and(|s| s == file)
                        && file.ends_with(".json")
                );
                let mut bytes = vec![];
                let f = File::options()
                    .read(true)
                    .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
                    .open(directory()?.join(file))
                    .await?;
                ensure!(f.metadata().await?.is_file());
                f.take(8193).read_to_end(&mut bytes).await?;
                ensure!(bytes.len() <= 8192);
                bytes
            }
            Reader::WorkerPython {
                profile, script, ..
            } => {
                let command = if profile == Profile::Hermes {
                    "/opt/homebrew/bin/python3 -I -B -"
                } else {
                    "python -I -B -"
                };
                ssh(target, command, script.as_bytes(), 12, 8192).await?
            }
        };
        let metrics: Metrics = serde_json::from_slice(&data)?;
        let status = metrics.state()?;
        let age = now() - stamp(&metrics.as_of)?;
        ensure!(age >= -TTL);
        Ok((metrics, if age > TTL { "stale" } else { status }))
    }
}
pub async fn collect(rows: &[Target], defs: &[Project]) -> Vec<Run> {
    join_all(defs.iter().filter_map(|p| {
        let d = p.target(rows)?;
        Some(async move {
            let (metrics, state) = match p.metrics(d).await {
                Ok((m, s)) => (Some(m), s),
                Err(_) => (None, "unknown"),
            };
            Run {
                context: None,
                bot: None,
                started_at: None,
                recorded_at: None,
                id: p.id.into(),
                title: p.title.into(),
                device: p.device.into(),
                project: Some(p.project.into()),
                evidence: p.evidence.map(Into::into),
                source: "monitor".into(),
                state: state.into(),
                metrics: Some(metrics),
            }
        })
    }))
    .await
}
