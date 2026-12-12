use crate::{journal, model::Snapshot, report};
use anyhow::{Result, ensure};
use bytes::Bytes;
use futures_util::future::BoxFuture;
use http_body_util::{BodyExt, Empty, Full, Limited};
use hyper::{HeaderMap, Method, Request, Response, StatusCode, service::service_fn};
use hyper_util::rt::{TokioIo, TokioTimer};
use std::{
    convert::Infallible,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    net::{TcpListener, TcpStream},
    sync::{Semaphore, watch},
    time::timeout,
};

pub const ADDRESS: &str = "127.0.0.1:4178";
type Scan = Arc<dyn Fn() -> BoxFuture<'static, Result<Snapshot>> + Send + Sync>;
type Reply = Response<Full<Bytes>>;
struct Cache {
    db: Snapshot,
    html: Bytes,
}
impl Cache {
    fn new(db: Snapshot) -> Result<Self> {
        db.validate()?;
        let html = Bytes::from(report::page(&db, true, false));
        Ok(Self { db, html })
    }
}
struct State {
    cache: Arc<Cache>,
    pending: Option<watch::Receiver<Option<bool>>>,
}
struct Desk {
    scan: Scan,
    decorate: fn(Snapshot) -> Result<Snapshot>,
    state: Mutex<State>,
    host: String,
    origin: String,
}
impl Desk {
    fn cache(&self) -> Arc<Cache> {
        self.state.lock().unwrap().cache.clone()
    }
    // A refresh outlives the initiating HTTP connection. Other reads use the previous snapshot.
    async fn refresh(self: &Arc<Self>) -> Result<()> {
        let mut wait = {
            let mut state = self.state.lock().unwrap();
            if let Some(active) = &state.pending {
                active.clone()
            } else {
                let (tx, rx) = watch::channel(None);
                state.pending = Some(rx.clone());
                let desk = self.clone();
                let previous = state.cache.clone();
                tokio::spawn(async move {
                    let result = (desk.scan)().await.and_then(|mut db| {
                        db.reconcile(&previous.db);
                        Cache::new(db)
                    });
                    let mut guard = desk.state.lock().unwrap();
                    let success = result.is_ok();
                    if let Ok(next) = result {
                        guard.cache = Arc::new(next);
                    }
                    guard.pending = None;
                    tx.send_replace(Some(success));
                });
                rx
            }
        };
        let success = *wait.wait_for(Option::is_some).await?;
        ensure!(success == Some(true));
        Ok(())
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
            (&Method::GET, "/") => response(200, "text/html", self.cache().html.clone()),
            (&Method::GET, "/healthz") => response(200, "text/plain", "CueUp"),
            (&Method::GET, "/favicon.ico") => error(204),
            (&Method::GET, "/api/status") | (&Method::POST, "/api/refresh") => {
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
                if refresh && self.refresh().await.is_err() {
                    return error(503);
                }
                match (self.decorate)(self.cache().db.clone())
                    .and_then(|db| Ok(serde_json::to_vec(&db)?))
                {
                    Ok(body) => response(200, "application/json", body),
                    Err(_) => error(503),
                }
            }
            (_, "/api/refresh") => error(405),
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

pub async fn serve(listener: TcpListener, scan: Scan) -> Result<()> {
    let host = listener.local_addr()?.to_string();
    let cache = Arc::new(Cache::new(scan().await?)?);
    let desk = Arc::new(Desk {
        origin: format!("http://{host}"),
        host,
        scan,
        decorate: journal::decorate,
        state: Mutex::new(State {
            cache,
            pending: None,
        }),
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
    use crate::model::{iso, now};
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
        let cache = Arc::new(Cache::new(sample.clone()).unwrap());
        let scan = Arc::new(move || -> BoxFuture<'static, Result<Snapshot>> {
            let iteration = counter.fetch_add(1, Ordering::Relaxed);
            let mut db = sample.clone();
            Box::pin(async move {
                tokio::task::yield_now().await;
                ensure!(iteration == 0);
                db.devices[0].sessions = Some(7);
                Ok(db)
            })
        });
        Arc::new(Desk {
            scan,
            decorate: Ok,
            host: ADDRESS.into(),
            origin: format!("http://{ADDRESS}"),
            state: Mutex::new(State {
                cache,
                pending: None,
            }),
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
        assert_eq!(desk.cache().db.devices[0].sessions, Some(7));
    }
}
