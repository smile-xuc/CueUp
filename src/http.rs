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
    guide: Option<serde_json::Value>,
    #[serde(rename = "boardVersion")]
    board_version: Option<String>,
}
struct Desk {
    chat: Option<crate::chat::Gateway>,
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
            let guide = crate::guide::build(&live, &candidates).ok();
            serde_json::to_vec(&Progress {
                live,
                candidates,
                guide,
                board_version: crate::board::modified(),
            })?
        } else {
            serde_json::to_vec(&live.snapshot)?
        })
    }
    async fn handle<B: hyper::body::Body<Data = Bytes> + Unpin>(
        self: Arc<Self>,
        req: Request<B>,
    ) -> Reply
    where
        B::Error: Into<Box<dyn std::error::Error + Send + Sync>>,
    {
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
                report::page(
                    &self.scans.read().snapshot,
                    true,
                    false,
                    self.chat.is_some(),
                ),
            ),
            (&Method::GET, "/healthz") => response(200, "text/plain", "CueUp"),
            (&Method::GET, "/favicon.ico") => error(204),
            // One read-only probe, shared with refresh. No prompt, remote
            // command, model call or fallback to other devices is accepted.
            (&Method::POST, "/api/inspect") => {
                if !one(h, "origin", &self.origin)
                    || !one(h, "x-cueup", "inspect")
                    || h.contains_key("transfer-encoding")
                    || (h.contains_key("content-length") && !one(h, "content-length", "0"))
                {
                    return error(403);
                }
                let Some(id) = h.get("x-cueup-device").and_then(|v| v.to_str().ok()) else {
                    return error(400);
                };
                if !model::id(id) || !one(h, "x-cueup-device", id) || h.contains_key("x-cueup-part")
                {
                    return error(400);
                }
                let Some(waits) = self
                    .scans
                    .start_parts(Some(id), Some(crate::collect::Part::Check))
                else {
                    return error(404);
                };
                if !matches!(
                    timeout(Duration::from_secs(30), Refresh::wait(waits)).await,
                    Ok(Ok(()))
                ) {
                    return error(503);
                }
                let live = self.scans.read();
                let Some((d, info)) = live
                    .snapshot
                    .devices
                    .iter()
                    .zip(&live.checks)
                    .find(|(d, c)| d.id == id && c.id == id && c.checked_at.is_some())
                else {
                    return error(503);
                };
                response(
                    200,
                    "application/json",
                    serde_json::json!({
                        "id": id, "checkedAt":info.checked_at, "link":d.link,
                        "check":d.check,"error":info.error,"checkMs":info.check_ms
                    })
                    .to_string(),
                )
            }
            (&Method::GET, "/api/board") => {
                if !one(h, "x-cueup", "board")
                    || (h.contains_key("origin") && !one(h, "origin", &self.origin))
                {
                    return error(403);
                }
                match tokio::task::spawn_blocking(crate::board::view).await {
                    Ok(Ok(value)) => response(200, "application/json", value.to_string()),
                    _ => error(503),
                }
            }
            (&Method::POST, "/api/board") => {
                if !one(h, "origin", &self.origin)
                    || !one(h, "x-cueup", "board")
                    || !one(h, "content-type", "application/json")
                    || h.contains_key("transfer-encoding")
                {
                    return error(403);
                }
                let Some(size) = h
                    .get("content-length")
                    .and_then(|s| s.to_str().ok()?.parse::<usize>().ok())
                else {
                    return error(400);
                };
                if !(1..=crate::board::LIMIT).contains(&size)
                    || !one(h, "content-length", &size.to_string())
                {
                    return error(413);
                }
                let Ok(Ok(body)) = timeout(
                    Duration::from_secs(4),
                    Limited::new(req.into_body(), size).collect(),
                )
                .await
                else {
                    return error(400);
                };
                let bytes = body.to_bytes();
                if bytes.len() != size {
                    return error(400);
                }
                let Ok(action) = serde_json::from_slice::<crate::board::Human>(&bytes) else {
                    return error(400);
                };
                match tokio::task::spawn_blocking(move || crate::board::human(action)).await {
                    Ok(Ok(value)) => response(200, "application/json", value.to_string()),
                    Ok(Err(_)) => error(409),
                    Err(_) => error(503),
                }
            }
            (&Method::POST, "/api/chat") => {
                let Some(gateway) = &self.chat else {
                    return error(404);
                };
                if !one(h, "origin", &self.origin)
                    || !one(h, "x-cueup", "confirm-chat")
                    || !one(h, "content-type", "application/json")
                    || h.contains_key("transfer-encoding")
                {
                    return error(403);
                }
                let Some(size) = h
                    .get("content-length")
                    .and_then(|v| v.to_str().ok()?.parse::<usize>().ok())
                else {
                    return error(400);
                };
                if size == 0 || size > crate::chat::LIMIT {
                    return error(413);
                }
                static SLOT: Semaphore = Semaphore::const_new(1);
                let Ok(_permit) = SLOT.try_acquire() else {
                    return error(429);
                };
                let Ok(Ok(body)) = timeout(
                    Duration::from_secs(4),
                    Limited::new(req.into_body(), crate::chat::LIMIT).collect(),
                )
                .await
                else {
                    return error(400);
                };
                let bytes = body.to_bytes();
                if bytes.len() != size {
                    return error(400);
                }
                let Ok(query) = crate::chat::Query::parse(&bytes) else {
                    return error(400);
                };
                match gateway.reply(query).await {
                    Ok(answer) => response(
                        200,
                        "application/json",
                        serde_json::json!({"answer":answer}).to_string(),
                    ),
                    Err(_) => error(502),
                }
            }
            (&Method::POST, "/api/balance/caches") => {
                if !one(h, "x-cueup", "measure")
                    || !one(h, "origin", &self.origin)
                    || h.contains_key("transfer-encoding")
                    || (h.contains_key("content-length") && !one(h, "content-length", "0"))
                {
                    return error(403);
                }
                static MEASURE: Semaphore = Semaphore::const_new(1);
                let Ok(_permit) = MEASURE.try_acquire() else {
                    return error(429);
                };
                response(
                    200,
                    "application/json",
                    crate::balance::caches().await.to_string(),
                )
            }
            (&Method::POST, "/api/nearby") => {
                if !one(h, "x-cueup", "discover")
                    || !one(h, "origin", &self.origin)
                    || h.contains_key("transfer-encoding")
                    || (h.contains_key("content-length") && !one(h, "content-length", "0"))
                {
                    return error(403);
                }
                static BROWSE: Semaphore = Semaphore::const_new(1);
                let Ok(_permit) = BROWSE.try_acquire() else {
                    return error(429);
                };
                response(
                    200,
                    "application/json",
                    crate::nearby::discover().await.to_string(),
                )
            }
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

pub async fn serve(
    listener: TcpListener,
    scans: Arc<Refresh>,
    chat: Option<crate::chat::Gateway>,
) -> Result<()> {
    let host = listener.local_addr()?.to_string();
    scans.start(None);
    let desk = Arc::new(Desk {
        origin: format!("http://{host}"),
        host,
        chat,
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
pub async fn read_api(action: &str) -> Result<serde_json::Value> {
    ensure!(matches!(action, "status" | "refresh" | "live"));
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
            .header("X-CueUp", if action == "live" { "status" } else { action })
            .body(Empty::<Bytes>::new())?;
        let res = sender.send_request(req).await?;
        ensure!(res.status() == StatusCode::OK);
        let bytes = Limited::new(res.into_body(), 8 * 1024 * 1024)
            .collect()
            .await
            .map_err(|_| anyhow::anyhow!("invalid response"))?
            .to_bytes();
        Ok::<_, anyhow::Error>(serde_json::from_slice(&bytes)?)
    })
    .await?
}
pub async fn fetch(action: &str) -> Result<Snapshot> {
    let mut db: Snapshot = serde_json::from_value(read_api(action).await?)?;
    db.validate()?;
    db.normalize();
    Ok(db)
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
            chat: None,
            scans: Refresh::with_scan(sample, vec![vec![Part::Check]], scan).unwrap(),
            decorate: Ok,
            host: ADDRESS.into(),
            origin: format!("http://{ADDRESS}"),
        })
    }
    #[tokio::test]
    async fn chat_is_opt_in_same_origin_bounded_and_text_only() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!(
            "http://{}/v1/chat/completions",
            listener.local_addr().unwrap()
        );
        let n = Arc::new(AtomicUsize::new(0));
        let mut app = desk(n.clone());
        Arc::get_mut(&mut app).unwrap().chat =
            Some(crate::chat::Gateway::new(&url, "demo".into(), None).unwrap());
        let post = |origin: &str, action: &str, body: &str| {
            request("POST", "/api/chat")
                .header("Origin", origin)
                .header("X-CueUp", action)
                .header("Content-Type", "application/json")
                .header("Content-Length", body.len())
                .body(Full::new(Bytes::copy_from_slice(body.as_bytes())))
                .unwrap()
        };
        let good = r#"{"question":"hello","context":"summary","history":[{"question":"before","answer":"first reply"}]}"#;
        for (req, code) in [
            (post("https://site.invalid", "confirm-chat", good), 403),
            (post(&app.origin, "status", good), 403),
            (post(&app.origin, "confirm-chat", "{}"), 400),
            (
                post(
                    &app.origin,
                    "confirm-chat",
                    &"x".repeat(crate::chat::LIMIT + 1),
                ),
                413,
            ),
        ] {
            assert_eq!(app.clone().handle(req).await.status(), code);
        }
        let server = tokio::spawn(async move {
            for malicious in [false, true] {
                let (io, _) = listener.accept().await.unwrap();
                let service = service_fn(move |req: Request<hyper::body::Incoming>| async move {
                    assert_eq!(req.uri().path(), "/v1/chat/completions");
                    let data: serde_json::Value = serde_json::from_slice(
                        &req.into_body().collect().await.unwrap().to_bytes(),
                    )
                    .unwrap();
                    assert_eq!(data["model"], "demo");
                    assert_eq!(data["messages"][1]["content"], "before");
                    assert_eq!(data["messages"][2]["content"], "first reply");
                    assert!(
                        data["messages"][3]["content"]
                            .as_str()
                            .unwrap()
                            .contains("hello")
                    );
                    assert!(data.get("tools").is_none());
                    let mut msg = serde_json::json!({"content":"text reply"});
                    if malicious {
                        msg["tool_calls"] = serde_json::json!([{}]);
                    }
                    let body = serde_json::json!({"choices":[{"message":msg}]}).to_string();
                    Ok::<_, Infallible>(
                        Response::builder()
                            .header("Connection", "close")
                            .body(Full::new(Bytes::from(body)))
                            .unwrap(),
                    )
                });
                hyper::server::conn::http1::Builder::new()
                    .serve_connection(TokioIo::new(io), service)
                    .await
                    .unwrap();
            }
        });
        let send = || app.clone().handle(post(&app.origin, "confirm-chat", good));
        let reply = send().await;
        assert_eq!(reply.status(), 200);
        assert_eq!(
            reply.into_body().collect().await.unwrap().to_bytes(),
            r#"{"answer":"text reply"}"#
        );
        assert_eq!(send().await.status(), 502);
        server.await.unwrap();
        assert_eq!(n.load(Ordering::Relaxed), 0);
    }
    fn request(method: &str, path: &str) -> hyper::http::request::Builder {
        Request::builder()
            .method(method)
            .uri(path)
            .header("Host", ADDRESS)
    }
    fn refresh() -> Request<Empty<Bytes>> {
        request("POST", "/api/refresh")
            .header("X-CueUp", "refresh")
            .header("Origin", format!("http://{ADDRESS}"))
            .body(Empty::<Bytes>::new())
            .unwrap()
    }
    #[tokio::test]
    async fn board_only_accepts_same_origin_human_actions() {
        let d = desk(Arc::new(AtomicUsize::new(0)));
        let valid = format!("http://{ADDRESS}");
        let post = |origin: &str| {
            request("POST", "/api/board")
                .header("x-cueup", "board")
                .header("content-type", "application/json")
                .header("origin", origin)
        };
        let forged = Bytes::from_static(br#"{"action":"submit","text":"fake","actor":"human"}"#);
        for (req, expected) in [
            (request("GET", "/api/board"), 403),
            (request("POST", "/api/board"), 403),
            (post("http://other.invalid"), 403),
            (post(&valid).header("transfer-encoding", "chunked"), 403),
            (
                post(&valid).header("content-length", crate::board::LIMIT + 1),
                413,
            ),
            (post(&valid).header("content-length", forged.len()), 400),
        ] {
            let req = req.body(Full::new(forged.clone())).unwrap();
            assert_eq!(d.clone().handle(req).await.status(), expected);
        }
    }
    #[tokio::test]
    async fn gates_methods_origin_host_and_bodies() {
        let n = Arc::new(AtomicUsize::new(0));
        let d = desk(n.clone());
        for (request, status) in [
            (request("GET", "/api/status"), 403),
            (request("POST", "/api/nearby"), 403),
            (
                request("POST", "/api/nearby")
                    .header("X-CueUp", "discover")
                    .header("Origin", "http://bad.invalid"),
                403,
            ),
            (
                request("POST", "/api/nearby")
                    .header("X-CueUp", "discover")
                    .header("Origin", format!("http://{ADDRESS}"))
                    .header("Content-Length", "1"),
                403,
            ),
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
            (request("POST", "/api/chat"), 404),
            (request("POST", "/api/run"), 404),
            (request("POST", "/api/telegram"), 404),
            (request("POST", "/api/follow"), 404),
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
                d.clone()
                    .handle(request.body(Empty::<Bytes>::new()).unwrap())
                    .await
                    .status(),
                status
            );
        }
        let page = d
            .handle(request("GET", "/").body(Empty::<Bytes>::new()).unwrap())
            .await;
        assert_eq!(page.headers()["cache-control"], "no-store");
        let bytes = page.into_body().collect().await.unwrap().to_bytes();
        let html = std::str::from_utf8(&bytes).unwrap();
        assert!(html.contains("\"live\":true") && !html.contains("新版本验收"));
        assert_eq!(n.load(Ordering::Relaxed), 0);
    }
    #[tokio::test]
    async fn inspect_is_single_target_and_rejects_unverified_results() {
        let n = Arc::new(AtomicUsize::new(0));
        let desk = desk(n.clone());
        let post = || {
            request("POST", "/api/inspect")
                .header("X-CueUp", "inspect")
                .header("Origin", &desk.origin)
        };
        let header = "X-CueUp-Device";
        for (req, status) in [
            (post(), 400),
            (post().header(header, "missing"), 404),
            (
                post().header(header, "example").header(header, "example"),
                400,
            ),
            (
                post()
                    .header(header, "example")
                    .header("Content-Length", "42"),
                403,
            ),
            (
                request("POST", "/api/inspect").header(header, "example"),
                403,
            ),
            (
                post()
                    .header(header, "example")
                    .header("X-CueUp-Part", "projects"),
                400,
            ),
        ] {
            assert_eq!(
                desk.clone()
                    .handle(req.body(Empty::<Bytes>::new()).unwrap())
                    .await
                    .status(),
                status
            );
        }
        assert_eq!(n.load(Ordering::Relaxed), 0);
        let ask = || {
            desk.clone().handle(
                post()
                    .header(header, "example")
                    .body(Empty::<Bytes>::new())
                    .unwrap(),
            )
        };
        let reply = ask().await;
        assert_eq!(reply.status(), 200);
        let body = reply.into_body().collect().await.unwrap().to_bytes();
        let result: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(result["check"], "cli");
        assert_eq!(result["id"], "example");
        assert_eq!(result.as_object().unwrap().len(), 6);
        assert_eq!(ask().await.status(), 503);
        assert_eq!(n.load(Ordering::Relaxed), 2);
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
                request("POST", "/api/balance/caches").header("X-CueUp", "measure"),
                403,
            ),
            (
                request("POST", "/api/balance/caches")
                    .header("Origin", &desk.origin)
                    .header("X-CueUp", "measure")
                    .header("Content-Length", "8"),
                403,
            ),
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
                desk.clone()
                    .handle(req.body(Empty::<Bytes>::new()).unwrap())
                    .await
                    .status(),
                status
            );
        }
        tokio::task::yield_now().await;
        assert_eq!(n.load(Ordering::Relaxed), 0);
        let reply = desk
            .clone()
            .handle(
                post()
                    .header(header, "example")
                    .body(Empty::<Bytes>::new())
                    .unwrap(),
            )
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
