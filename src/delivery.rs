//! One detached batch, with retries until the reading CLI has flushed stdout.
//! Neither the payload nor the acknowledgement needs persistent storage.
use crate::{sessions::identifier, spaces};
use anyhow::{Result, ensure};
use serde_json::Value;
use std::{io::Write, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{UnixListener, UnixStream},
    time::timeout,
};

const MAX_RESULT: u64 = 52 * 1024 * 1024;
const RETENTION: Duration = Duration::from_secs(600);
const CLIENT_LIMIT: Duration = Duration::from_secs(30);

fn acknowledgement(id: &str) -> String {
    format!("ACK {id}\n")
}

pub async fn follow(id: &str) -> Result<()> {
    ensure!(identifier(id));
    let path = spaces::root("turns", false)?.join(format!("{id}.sock"));
    let socket = UnixStream::connect(path).await?;
    timeout(
        Duration::from_secs(330),
        receive(socket, id, std::io::stdout()),
    )
    .await?
}

async fn receive(mut socket: UnixStream, id: &str, mut output: impl Write) -> Result<()> {
    let mut buf = Vec::new();
    (&mut socket)
        .take(MAX_RESULT + 1)
        .read_to_end(&mut buf)
        .await?;
    ensure!(buf.len() as u64 <= MAX_RESULT);
    let result: Value = serde_json::from_slice(&buf)?;
    ensure!(
        result["batch"] == id
            && result["results"]
                .as_array()
                .is_some_and(|v| (1..=8).contains(&v.len()))
    );
    // A closed pipe or a failed flush leaves the batch available to a later reader.
    writeln!(output, "{result}")?;
    output.flush()?;
    socket.write_all(acknowledgement(id).as_bytes()).await?;
    socket.shutdown().await?;
    Ok(())
}

async fn transfer(mut socket: UnixStream, bytes: &[u8], ack: &[u8]) -> Result<()> {
    socket.write_all(bytes).await?;
    // EOF frames the JSON. Keep the other half open for the client's receipt.
    socket.shutdown().await?;
    let mut received = Vec::new();
    socket
        .take(ack.len() as u64 + 1)
        .read_to_end(&mut received)
        .await?;
    ensure!(received == ack);
    Ok(())
}

pub async fn deliver(listener: UnixListener, result: &Value) -> Result<()> {
    let id = result["batch"]
        .as_str()
        .filter(|s| identifier(s))
        .ok_or_else(|| anyhow::anyhow!("batch"))?;
    let bytes = serde_json::to_vec(result)?;
    ensure!(bytes.len() as u64 <= MAX_RESULT);
    serve(
        listener,
        &bytes,
        acknowledgement(id).as_bytes(),
        RETENTION,
        CLIENT_LIMIT,
    )
    .await
}

async fn serve(
    listener: UnixListener,
    bytes: &[u8],
    ack: &[u8],
    retention: Duration,
    client_limit: Duration,
) -> Result<()> {
    // The absolute expiry never slides, even if a client connects and stalls.
    timeout(retention, async {
        loop {
            let (socket, _) = listener.accept().await?;
            if matches!(
                timeout(client_limit, transfer(socket, bytes, ack)).await,
                Ok(Ok(()))
            ) {
                return Ok(());
            }
        }
    })
    .await
    .unwrap_or(Ok(()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::{io, path::Path};
    use uuid::Uuid;

    struct BrokenPipe;
    impl Write for BrokenPipe {
        fn write(&mut self, b: &[u8]) -> io::Result<usize> {
            Ok(b.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Err(io::ErrorKind::BrokenPipe.into())
        }
    }
    #[tokio::test]
    async fn only_a_flushed_result_acknowledges_the_batch() {
        let id = Uuid::new_v4().simple().to_string();
        let result = json!({"batch":id,"results":[{"state":"reply","reply":"example"}]});
        let dir = spaces::private(Path::new("/tmp").join(&id), true).unwrap();
        let path = dir.join("sample.sock");
        let listener = UnixListener::bind(&path).unwrap();
        let clients = async {
            // Reading every byte without confirming it used to lose the result.
            for ack in ["", "ACK wrong\n"] {
                let mut socket = UnixStream::connect(&path).await.unwrap();
                let mut buf = Vec::new();
                socket.read_to_end(&mut buf).await.unwrap();
                assert_eq!(serde_json::from_slice::<Value>(&buf).unwrap(), result);
                socket.write_all(ack.as_bytes()).await.unwrap();
            }
            assert!(
                receive(UnixStream::connect(&path).await.unwrap(), &id, BrokenPipe)
                    .await
                    .is_err()
            );
            let mut output = Vec::new();
            assert!(
                receive(
                    UnixStream::connect(&path).await.unwrap(),
                    "wrong",
                    &mut output
                )
                .await
                .is_err()
            );
            assert!(output.is_empty());
            receive(UnixStream::connect(&path).await.unwrap(), &id, &mut output)
                .await
                .unwrap();
            assert_eq!(serde_json::from_slice::<Value>(&output).unwrap(), result);
        };
        timeout(Duration::from_secs(3), async {
            let (done, ()) = tokio::join!(deliver(listener, &result), clients);
            done.unwrap();
        })
        .await
        .unwrap();
        assert!(UnixStream::connect(&path).await.is_err());
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }

    #[tokio::test]
    async fn stalled_reader_cannot_exhaust_the_retry_window() {
        let dir =
            spaces::private(Path::new("/tmp").join(Uuid::new_v4().to_string()), true).unwrap();
        let path = dir.join("sample.sock");
        let listener = UnixListener::bind(&path).unwrap();
        let idle = UnixStream::connect(&path).await.unwrap();
        let mut retry = UnixStream::connect(&path).await.unwrap();
        let (done, ()) = tokio::join!(
            serve(
                listener,
                b"data",
                b"ack",
                Duration::from_secs(2),
                Duration::from_millis(100)
            ),
            async {
                let mut buf = Vec::new();
                retry.read_to_end(&mut buf).await.unwrap();
                assert_eq!(buf, b"data");
                retry.write_all(b"ack").await.unwrap();
                retry.shutdown().await.unwrap();
            }
        );
        done.unwrap();
        drop(idle);
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }
}
