use crate::model::Snapshot;
use anyhow::Result;
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::sync::LazyLock;

static TEMPLATE: LazyLock<String> = LazyLock::new(|| {
    let code = concat!(
        include_str!("model.js"),
        "\n",
        include_str!("task-model.js"),
        "\n",
        include_str!("organizer.js"),
        "\n",
        include_str!("work-tools.js"),
        "\n",
        include_str!("tasks.js"),
        "\n",
        include_str!("guide-model.js"),
        "\n",
        include_str!("guide.js"),
        "\n",
        include_str!("dialogue-model.js"),
        "\n",
        include_str!("dictation.js"),
        "\n",
        include_str!("dialogue.js"),
        "\n",
        include_str!("board-story.js"),
        "\n",
        include_str!("board.js"),
        "\n",
        include_str!("navigation.js"),
        "\n",
        include_str!("workbench.js"),
        "\n",
        include_str!("app.js")
    );
    let digest = STANDARD.encode(Sha256::digest(code.as_bytes()));
    include_str!("template.html")
        .replace("__DIGEST__", &digest)
        .replace(
            "__STYLE__",
            concat!(
                include_str!("style.css"),
                "\n",
                include_str!("workbench.css"),
                "\n",
                include_str!("tasks.css"),
                "\n",
                include_str!("work-tools.css"),
                "\n",
                include_str!("guide.css"),
                "\n",
                include_str!("dialogue.css"),
                "\n",
                include_str!("board.css")
            ),
        )
        .replace("__CODE__", code)
});
pub fn page(db: &Snapshot, live: bool, example: bool, chat: bool) -> String {
    let installed = live
        && crate::config::directory()
            .is_ok_and(|dir| dir.ends_with("CueUp") && dir.join("cueup").is_file());
    let demo_board = (example && !live).then(|| {
        serde_json::from_str::<serde_json::Value>(include_str!("../examples/board.json")).unwrap()
    });
    let seed = json!({"snapshot":db,"example":example,"demoBoard":demo_board,"live":live,"installed":installed,"chat":live && chat})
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
    Ok(page(&db, false, bytes.is_none(), false))
}
