use crate::config::Target;
use anyhow::{Result, ensure};
use std::{process::Stdio, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
    time::timeout,
};

// SSH reserves 255 for transport errors. A foreground command returning a
// different failure status has exited, even though its output is unusable.
#[derive(Debug)]
pub(crate) struct UnsuccessfulExit;
impl std::fmt::Display for UnsuccessfulExit {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("unsuccessful exit")
    }
}
impl std::error::Error for UnsuccessfulExit {}

/// Kill the child on cancellation, timeout or excess output. Never echo its stderr.
pub async fn run(
    mut command: Command,
    input: &[u8],
    seconds: u64,
    limit: usize,
) -> Result<Vec<u8>> {
    let mut child = command
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let mut stdin = child.stdin.take().unwrap();
    let output = child.stdout.take().unwrap();
    let write = async move {
        stdin.write_all(input).await?;
        drop(stdin);
        Ok::<_, anyhow::Error>(())
    };
    let read = async move {
        let mut data = vec![];
        output.take(limit as u64 + 1).read_to_end(&mut data).await?;
        ensure!(data.len() <= limit);
        Ok::<_, anyhow::Error>(data)
    };
    let work = async {
        let (_, out) = tokio::try_join!(write, read)?;
        let status = child.wait().await?;
        if matches!(status.code(), Some(1..=254)) {
            return Err(UnsuccessfulExit.into());
        }
        ensure!(status.success());
        Ok::<_, anyhow::Error>(out)
    };
    timeout(Duration::from_secs(seconds), work).await?
}
pub async fn ssh(
    row: &Target,
    command: &str,
    input: &[u8],
    seconds: u64,
    limit: usize,
) -> Result<Vec<u8>> {
    let target = row
        .alias
        .as_deref()
        .ok_or_else(|| anyhow::anyhow!("missing alias"))?;
    let mut ssh = Command::new("/usr/bin/ssh");
    ssh.args([
        "-T",
        "-o",
        "BatchMode=yes",
        "-o",
        "StrictHostKeyChecking=yes",
        "-o",
        "UpdateHostKeys=no",
        "-o",
        "ForwardAgent=no",
        "-o",
        "ForwardX11=no",
        "-o",
        "ClearAllForwardings=yes",
        "-o",
        "ControlMaster=no",
        "-o",
        "ControlPath=none",
        "-o",
        "ConnectTimeout=5",
        "--",
        target,
        command,
    ]);
    run(ssh, input, seconds, limit).await
}
