use crate::model::Snapshot;
use anyhow::Result;
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::sync::LazyLock;

static TEMPLATE: LazyLock<String> = LazyLock::new(|| {
    let code = concat!(include_str!("model.js"), "\n", include_str!("app.js"));
    let digest = STANDARD.encode(Sha256::digest(code.as_bytes()));
    include_str!("template.html")
        .replace("__DIGEST__", &digest)
        .replace("__STYLE__", include_str!("style.css"))
        .replace("__CODE__", code)
});
pub fn page(db: &Snapshot, live: bool, example: bool) -> String {
    let seed = json!({"snapshot":db,"example":example,"live":live})
        .to_string()
        .replace('<', "\\u003c");
    TEMPLATE
        .replace("__CONNECT__", if live { "'self'" } else { "'none'" })
        .replace("__SEED__", &seed)
}
pub fn offline(bytes: Option<&[u8]>) -> Result<String> {
    let mut db: Snapshot =
        serde_json::from_slice(bytes.unwrap_or(include_bytes!("../examples/demo.json")))?;
    db.validate()?;
    db.normalize();
    Ok(page(&db, false, bytes.is_none()))
}
