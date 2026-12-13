//! Inspect the public web app manifest. No SDK, authentication or entity API.
use bytes::Bytes;
use http_body_util::{BodyExt, Empty, Limited};
use hyper::{Request, StatusCode, client::conn::http1};
use hyper_util::rt::TokioIo;
use serde::Deserialize;
use std::{io::ErrorKind, net::Ipv4Addr, time::Duration};
use tokio::{net::TcpStream, time::timeout};

type WebResult = Result<(), &'static str>;

fn connect_error(error: std::io::Error) -> &'static str {
    match error.kind() {
        ErrorKind::ConnectionRefused => "refused",
        ErrorKind::PermissionDenied => "denied",
        ErrorKind::NetworkUnreachable | ErrorKind::HostUnreachable => "unreachable",
        ErrorKind::TimedOut => "timeout",
        _ => "connect",
    }
}

pub async fn check(ip: Ipv4Addr) -> WebResult {
    if !ip.is_private() {
        return Err("address");
    }
    // One retry for a transient transport error, within the original total budget.
    timeout(Duration::from_secs(4), async {
        let attempt = || async {
            let stream = TcpStream::connect((ip, 8123))
                .await
                .map_err(connect_error)?;
            inspect(stream).await
        };
        let first = timeout(Duration::from_millis(1800), attempt())
            .await
            .unwrap_or(Err("timeout"));
        match first {
            Err("connect" | "transport" | "unreachable" | "refused" | "timeout") => {
                tokio::time::sleep(Duration::from_millis(120)).await;
                attempt().await
            }
            result => result,
        }
    })
    .await
    .unwrap_or(Err("timeout"))
}

#[derive(Deserialize)]
struct Manifest {
    name: String,
    short_name: String,
}

async fn inspect(stream: TcpStream) -> WebResult {
    let request = Request::get("/manifest.json")
        .header(
            "Host",
            stream.peer_addr().map_err(connect_error)?.to_string(),
        )
        .header("Connection", "close")
        .body(Empty::<Bytes>::new())
        .map_err(|_| "request")?;
    let (mut sender, conn) = http1::handshake(TokioIo::new(stream))
        .await
        .map_err(|_| "transport")?;
    let read = async move {
        let response = sender
            .send_request(request)
            .await
            .map_err(|_| "transport")?;
        match response.status() {
            StatusCode::OK => (),
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => return Err("auth"),
            status if status.is_redirection() => return Err("redirect"),
            _ => return Err("http"),
        }
        let body = Limited::new(response.into_body(), 16 * 1024)
            .collect()
            .await
            .map_err(|e| {
                if e.is::<http_body_util::LengthLimitError>() {
                    "too_large"
                } else {
                    "transport"
                }
            })?
            .to_bytes();
        let app: Manifest = serde_json::from_slice(&body).map_err(|_| "manifest")?;
        if app.name != "Home Assistant" || app.short_name != "Home Assistant" {
            return Err("mismatch");
        }
        Ok(())
    };
    // Finish when the bounded response is complete, even on a persistent connection.
    tokio::pin!(read);
    tokio::select! {
        result = &mut read => result,
        _ = conn => read.await,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };

    async fn probe(status: u16, body: &str) -> WebResult {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let serve = async {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut request = Vec::new();
            while !request.ends_with(b"\r\n\r\n") {
                request.push(socket.read_u8().await.unwrap());
                assert!(request.len() < 512);
            }
            let request = String::from_utf8(request).unwrap().to_ascii_lowercase();
            assert!(request.starts_with("get /manifest.json http/1.1\r\n"));
            assert!(request.contains(&format!("host: {addr}\r\n")));
            assert!(!request.contains("authorization") && !request.contains("cookie"));
            let response = format!(
                "HTTP/1.1 {status} Test\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            socket.write_all(response.as_bytes()).await.unwrap();
        };
        let check = async { inspect(TcpStream::connect(addr).await.unwrap()).await };
        let (_, result) = timeout(Duration::from_secs(3), async { tokio::join!(serve, check) })
            .await
            .unwrap();
        result
    }

    #[tokio::test]
    async fn requires_a_matching_bounded_manifest_without_authentication() {
        let valid = r#"{"name":"Home Assistant","short_name":"Home Assistant","unrelated":true}"#;
        assert_eq!(probe(200, valid).await, Ok(()));
        assert_eq!(probe(302, valid).await, Err("redirect"));
        assert_eq!(probe(401, valid).await, Err("auth"));
        assert_eq!(probe(503, valid).await, Err("http"));
        assert_eq!(
            probe(200, "<html>Home Assistant</html>").await,
            Err("manifest")
        );
        assert_eq!(
            probe(200, r#"{"name":"Home Assistant","short_name":"Other"}"#).await,
            Err("mismatch")
        );
        assert_eq!(
            probe(200, &format!("{valid}{}", " ".repeat(16384))).await,
            Err("too_large")
        );
        assert_eq!(check(Ipv4Addr::LOCALHOST).await, Err("address"));
    }
}
