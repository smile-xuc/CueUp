use crate::{
    journal,
    model::{self, Snapshot},
    refresh::Refresh,
    report,
};
use anyhow::{Result, ensure};
use bytes::Bytes;
use http_body_util::{BodyExt, Empty, Full, Limited};
use hyper::{HeaderMap, Method, Request, Response, StatusCode, service::service_fn};
use hyper_util::rt::{TokioIo, TokioTimer};
use std::{convert::Infallible, sync::Arc, time::Duration};
use tokio::{
    net::{TcpListener, TcpStream},
    sync::Semaphore,
    time::timeout,
};

pub const ADDRESS: &str = "127.0.0.1:4178";
type Reply = Response<Full<Bytes>>;
#[derive(serde::Serialize)]
struct Progress {
    #[serde(flatten)]
    live: crate::refresh::Live,
    candidates: Vec<crate::routing::Candidate>,
}
struct Desk {
    scans: Arc<Refresh>,
    decorate: fn(Snapshot) -> Result<Snapshot>,
    host: String,
    origin: String,
}
impl Desk {
    fn data(&self, progress: bool) -> Result<Vec<u8>> {
        let mut live = self.scans.read();
        live.snapshot = (self.decorate)(live.snapshot)?;
        Ok(if progress {
            let candidates = crate::routing::candidates(&live.snapshot, model::now());
            serde_json::to_vec(&Progress { live, candidates })?
        } else {
            serde_json::to_vec(&live.snapshot)?
        })
    }
    async fn handle<B>(self: Arc<Self>, req: Request<B>) -> Reply {
        let h = req.headers();
        let method = req.method();
        if !one(h, "host", &self.host) || req.uri().authority().is_some() {
            return error(403);
        }
        match (
            method,
            req.uri().path_and_query().map(|s| s.as_str()).unwrap_or(""),
        ) {
            (&Method::GET, "/") => response(
                200,
                "text/html",
                report::page(&self.scans.read().snapshot, true, false),
            ),
            (&Method::GET, "/healthz") => response(200, "text/plain", "CueUp"),
            (&Method::GET, "/favicon.ico") => error(204),
            (&Method::GET, path) if path.starts_with("/api/space/") => {
                if !one(h, "x-cueup", "status")
                    || (h.contains_key("origin") && !one(h, "origin", &self.origin))
                {
                    return error(403);
                }
                let key = path["/api/space/".len()..].to_owned();
                if !crate::spaces::key(&key) {
                    return error(400);
                }
                match tokio::task::spawn_blocking(move || crate::spaces::list(&key)).await {
                    Ok(Ok(value)) => response(200, "application/json", value.to_string()),
                    _ => error(404),
                }
            }
            (&Method::GET, "/api/status")
            | (&Method::POST, "/api/refresh")
            | (&Method::GET | &Method::POST, "/api/live") => {
                let refresh = method == Method::POST;
                let action = if refresh { "refresh" } else { "status" };
                let key = if h.contains_key("x-cueup") {
                    "x-cueup"
                } else {
                    "x-crewup"
                };
                if !one(h, key, action)
                    || ((refresh || h.contains_key("origin")) && !one(h, "origin", &self.origin))
                    || h.contains_key("transfer-encoding")
                    || (h.contains_key("content-length") && !one(h, "content-length", "0"))
                {
                    return error(403);
                }
                let progress = req.uri().path() == "/api/live";
                let target = if let Some(value) = h.get("x-cueup-device") {
                    let Ok(id) = value.to_str() else {
                        return error(400);
                    };
                    if !progress || !refresh || !model::id(id) || !one(h, "x-cueup-device", id) {
                        return error(400);
                    }
                    Some(id)
                } else {
                    None
                };
                let only = if h.contains_key("x-cueup-part") {
                    if target.is_none() || !one(h, "x-cueup-part", "projects") {
                        return error(400);
                    }
                    Some(crate::collect::Part::Projects)
                } else {
                    None
                };
                if refresh {
                    let Some(waits) = self.scans.start_parts(target, only) else {
                        return error(404);
                    };
                    if !progress && Refresh::wait(waits).await.is_err() {
                        return error(503);
                    }
                }
                match self.data(progress) {
                    Ok(body) => response(
                        if progress && refresh { 202 } else { 200 },
                        "application/json",
                        body,
                    ),
                    Err(_) => error(503),
                }
            }
            (_, "/api/refresh" | "/api/live") => error(405),
            _ => error(404),
        }
    }
}
fn one(h: &HeaderMap, key: &str, value: &str) -> bool {
    let mut values = h.get_all(key).iter();
    values.next().is_some_and(|v| v == value) && values.next().is_none()
}
fn response(code: u16, kind: &str, data: impl Into<Bytes>) -> Reply {
    Response::builder()
        .status(code)
        .header("Content-Type", format!("{kind}; charset=utf-8"))
        .header("Cache-Control", "no-store")
        .header(
            "Content-Security-Policy",
            "frame-ancestors 'none'; object-src 'none'",
        )
        .header("X-Content-Type-Options", "nosniff")
        .header("Referrer-Policy", "no-referrer")
        .header("Cross-Origin-Resource-Policy", "same-origin")
        .body(Full::new(data.into()))
        .unwrap()
}
fn error(code: u16) -> Reply {
    response(code, "text/plain", "")
}

pub async fn serve(listener: TcpListener, scans: Arc<Refresh>) -> Result<()> {
    let host = listener.local_addr()?.to_string();
    scans.start(None);
    let desk = Arc::new(Desk {
        origin: format!("http://{host}"),
        host,
        scans,
        decorate: journal::decorate,
    });
    let slots = Arc::new(Semaphore::new(64));
    eprintln!("CueUp http://{}/", desk.host);
    loop {
        let slot = slots.clone().acquire_owned().await?;
        let (stream, _) = listener.accept().await?;
        let desk = desk.clone();
        tokio::spawn(async move {
            let _slot = slot;
            let service = service_fn(move |req| {
                let desk = desk.clone();
                async move { Ok::<_, Infallible>(desk.handle(req).await) }
            });
            let _ = hyper::server::conn::http1::Builder::new()
                .timer(TokioTimer::new())
                .header_read_timeout(Duration::from_secs(12))
                .max_buf_size(32 * 1024)
                .serve_connection(TokioIo::new(stream), service)
                .await;
        });
    }
}
pub async fn fetch(action: &str) -> Result<Snapshot> {
    ensure!(matches!(action, "status" | "refresh"));
    timeout(Duration::from_secs(28), async {
        let stream = TcpStream::connect(ADDRESS).await?;
        let (mut sender, conn) =
            hyper::client::conn::http1::handshake(TokioIo::new(stream)).await?;
        tokio::spawn(conn);
        let req = Request::builder()
            .method(if action == "refresh" {
                Method::POST
            } else {
                Method::GET
            })
            .uri(format!("/api/{action}"))
            .header("Host", ADDRESS)
            .header("Origin", format!("http://{ADDRESS}"))
            .header("X-CueUp", action)
            .body(Empty::<Bytes>::new())?;
        let res = sender.send_request(req).await?;
        ensure!(res.status() == StatusCode::OK);
        let bytes = Limited::new(res.into_body(), 8 * 1024 * 1024)
            .collect()
            .await
            .map_err(|_| anyhow::anyhow!("invalid response"))?
            .to_bytes();
        let mut db: Snapshot = serde_json::from_slice(&bytes)?;
        db.validate()?;
        db.normalize();
        Ok::<_, anyhow::Error>(db)
    })
    .await?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        collect::{Part, Update},
        model::{iso, now},
        refresh::Scan,
    };
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn desk(counter: Arc<AtomicUsize>) -> Arc<Desk> {
        let sample = Snapshot {
            schema: 1,
            captured_at: iso(now()),
            devices: vec![
                crate::config::parse(br#"[{"name":"Local","id":"example","profile":"local"}]"#)
                    .unwrap()[0]
                    .device(),
            ],
            runs: vec![],
        };
        let scan: Scan = Arc::new(move |_, _| {
            let iteration = counter.fetch_add(1, Ordering::Relaxed);
            Box::pin(async move {
                tokio::task::yield_now().await;
                Update::Check {
                    link: "local",
                    check: if iteration == 0 { "cli" } else { "invalid" },
                    sessions: Some(7),
                    error: None,
                }
            })
        });
        Arc::new(Desk {
            scans: Refresh::with_scan(sample, vec![vec![Part::Check]], scan).unwrap(),
            decorate: Ok,
            host: ADDRESS.into(),
            origin: format!("http://{ADDRESS}"),
        })
    }
    fn request(method: &str, path: &str) -> hyper::http::request::Builder {
        Request::builder()
            .method(method)
            .uri(path)
            .header("Host", ADDRESS)
    }
    fn refresh() -> Request<()> {
        request("POST", "/api/refresh")
            .header("X-CueUp", "refresh")
            .header("Origin", format!("http://{ADDRESS}"))
            .body(())
            .unwrap()
    }
    #[tokio::test]
    async fn gates_methods_origin_host_and_bodies() {
        let n = Arc::new(AtomicUsize::new(0));
        let d = desk(n.clone());
        for (request, status) in [
            (request("GET", "/api/status"), 403),
            (
                request("GET", "/api/status")
                    .header("X-CueUp", "status")
                    .header("Origin", "http://bad.invalid"),
                403,
            ),
            (
                request("GET", "/api/status").header("X-CrewUP", "status"),
                200,
            ),
            (request("GET", "/api/refresh"), 405),
            (
                request("POST", "/api/refresh").header("X-CueUp", "refresh"),
                403,
            ),
            (
                request("POST", "/api/refresh")
                    .header("Origin", d.origin.clone())
                    .header("X-CueUp", "refresh")
                    .header("Content-Length", "2"),
                403,
            ),
            (
                request("GET", "/healthz").header("Host", "bad.invalid"),
                403,
            ),
            (request("POST", "/api/send"), 404),
            (request("POST", "/api/run"), 404),
            (request("POST", "/api/space/abcdef0123456789"), 404),
            (request("GET", "/api/space/abcdef0123456789"), 403),
            (
                request("GET", "/api/space/abcdef0123456789")
                    .header("X-CueUp", "status")
                    .header("Origin", "http://bad.invalid"),
                403,
            ),
            (
                request("GET", "/api/space/../../files").header("X-CueUp", "status"),
                400,
            ),
            (request("POST", "/api/refresh?device=test"), 404),
        ] {
            assert_eq!(
                d.clone().handle(request.body(()).unwrap()).await.status(),
                status
            );
        }
        let page = d.handle(request("GET", "/").body(()).unwrap()).await;
        assert_eq!(page.headers()["cache-control"], "no-store");
        let bytes = page.into_body().collect().await.unwrap().to_bytes();
        let html = std::str::from_utf8(&bytes).unwrap();
        assert!(html.contains("\"live\":true") && !html.contains("新版本验收"));
        assert_eq!(n.load(Ordering::Relaxed), 0);
    }
    #[tokio::test]
    async fn scoped_refresh_rejects_bad_targets_without_falling_back_to_all() {
        let n = Arc::new(AtomicUsize::new(0));
        let desk = desk(n.clone());
        let post = || {
            request("POST", "/api/live")
                .header("X-CueUp", "refresh")
                .header("Origin", &desk.origin)
        };
        let header = "X-CueUp-Device";
        for (req, status) in [
            (
                request("POST", "/api/live").header("X-CueUp", "refresh"),
                403,
            ),
            (request("GET", "/api/live"), 403),
            (
                request("GET", "/api/live")
                    .header("X-CueUp", "status")
                    .header(header, "example"),
                400,
            ),
            (post().header(header, ""), 400),
            (post().header(header, "bad.id"), 400),
            (
                post().header(header, "example").header(header, "example"),
                400,
            ),
            (post().header(header, "absent"), 404),
            (post().header("X-CueUp-Part", "projects"), 400),
            (
                post()
                    .header(header, "example")
                    .header("X-CueUp-Part", "check"),
                400,
            ),
            (
                post()
                    .header(header, "example")
                    .header("X-CueUp-Part", "projects"),
                404,
            ),
        ] {
            assert_eq!(
                desk.clone().handle(req.body(()).unwrap()).await.status(),
                status
            );
        }
        tokio::task::yield_now().await;
        assert_eq!(n.load(Ordering::Relaxed), 0);
        let reply = desk
            .clone()
            .handle(post().header(header, "example").body(()).unwrap())
            .await;
        assert_eq!(reply.status(), 202);
        let body = reply.into_body().collect().await.unwrap().to_bytes();
        let data: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(data["checks"][0]["pending"][0], "check");
        assert_eq!(data["snapshot"]["schema"], 1);
        assert!(data["snapshot"]["devices"][0].get("alias").is_none());
    }
    #[tokio::test]
    async fn coalesces_reads_and_preserves_last_success() {
        let n = Arc::new(AtomicUsize::new(0));
        let desk = desk(n.clone());
        let (a, b) = tokio::join!(
            desk.clone().handle(refresh()),
            desk.clone().handle(refresh())
        );
        assert_eq!((a.status(), b.status()), (StatusCode::OK, StatusCode::OK));
        assert_eq!(n.load(Ordering::Relaxed), 1);
        assert_eq!(desk.clone().handle(refresh()).await.status(), 503);
        assert_eq!(desk.scans.read().snapshot.devices[0].sessions, Some(7));
    }
}
