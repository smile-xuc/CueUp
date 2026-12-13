use crate::config;
use anyhow::{Result, bail, ensure};
use serde_json::{Value, json};
use std::{
    fs::{self, DirBuilder},
    os::unix::fs::{DirBuilderExt, MetadataExt},
    path::{Path, PathBuf},
    process::Command,
};

pub(crate) fn key(s: &str) -> bool {
    s.len() == 16
        && s.bytes()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
}

pub(crate) fn private(path: PathBuf, create: bool) -> Result<PathBuf> {
    if create && path.symlink_metadata().is_err() {
        match DirBuilder::new().mode(0o700).create(&path) {
            Err(e) if e.kind() != std::io::ErrorKind::AlreadyExists => return Err(e.into()),
            _ => {}
        }
    }
    let meta = path.symlink_metadata()?;
    // SAFETY: getuid has no preconditions.
    ensure!(meta.is_dir() && meta.uid() == unsafe { libc::getuid() } && meta.mode() & 0o077 == 0);
    Ok(path)
}
pub(crate) fn root(name: &str, create: bool) -> Result<PathBuf> {
    let base = config::directory()?;
    if create && base.symlink_metadata().is_err() {
        DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&base)?;
    }
    let meta = base.symlink_metadata()?;
    ensure!(meta.is_dir() && meta.uid() == unsafe { libc::getuid() } && meta.mode() & 0o022 == 0);
    private(base.join(name), create)
}
fn folder(base: &Path, id: &str, create: bool) -> Result<PathBuf> {
    ensure!(key(id));
    let path = private(base.join(id), create)?;
    for child in ["files", "outputs"] {
        private(path.join(child), create)?;
    }
    Ok(path)
}
// No filenames, contents or local paths in web responses.
fn inventory(path: &Path) -> Result<Value> {
    let mut count = 0usize;
    let mut bytes = 0u64;
    for (i, item) in fs::read_dir(path)?.enumerate() {
        ensure!(i < 10000);
        let meta = item?.metadata()?;
        if meta.is_file() && meta.nlink() == 1 {
            count += 1;
            bytes = bytes.saturating_add(meta.len());
        }
    }
    Ok(json!({"count":count,"bytes":bytes}))
}
fn describe(dir: &Path) -> Result<Value> {
    Ok(json!({"files":inventory(&dir.join("files"))?,"outputs":inventory(&dir.join("outputs"))?}))
}
pub fn list(id: &str) -> Result<Value> {
    describe(&folder(&root("spaces", false)?, id, false)?)
}
pub fn execute(id: &str, action: &str) -> Result<Value> {
    ensure!(key(id));
    if action == "list" {
        return list(id);
    }
    ensure!(matches!(
        action,
        "init" | "files" | "outputs" | "terminal" | "browser"
    ));
    let dir = folder(&root("spaces", true)?, id, true)?;
    let files = dir.join("files");
    match action {
        "init" => return describe(&dir),
        "terminal" => {
            use std::io::IsTerminal;
            ensure!(std::io::stdin().is_terminal());
            let mut cmd = Command::new(if cfg!(target_os = "macos") {
                "/bin/zsh"
            } else {
                "/bin/sh"
            });
            if cfg!(target_os = "macos") {
                cmd.arg("-f");
            }
            ensure!(
                cmd.arg("-i")
                    .current_dir(&files)
                    .env("CUEUP_OUTPUTS", dir.join("outputs"))
                    .env("HISTFILE", "/dev/null")
                    .status()?
                    .success()
            );
        }
        "browser" => {
            let browser = [
                "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
                "/Applications/Chromium.app/Contents/MacOS/Chromium",
                "/usr/bin/chromium",
                "/usr/bin/google-chrome",
            ]
            .into_iter()
            .find(|s| Path::new(s).is_file())
            .ok_or_else(|| anyhow::anyhow!("browser"))?;
            let profile = private(dir.join("browser"), true)?;
            Command::new(browser)
                .arg(format!("--user-data-dir={}", profile.display()))
                .args([
                    "--no-first-run",
                    "--no-default-browser-check",
                    "--incognito",
                    "--new-window",
                    "about:blank",
                ])
                .spawn()?;
        }
        "files" | "outputs" => {
            let open = if cfg!(target_os = "macos") {
                "/usr/bin/open"
            } else {
                "/usr/bin/xdg-open"
            };
            ensure!(Command::new(open).arg(dir.join(action)).status()?.success());
        }
        _ => bail!("action"),
    }
    Ok(json!({"space":id,"action":action}))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn scoped_inventory_ignores_links_and_hides_names() {
        let root = private(
            std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()),
            true,
        )
        .unwrap();
        let a = folder(&root, "1234567890abcdef", true).unwrap();
        let b = folder(&root, "2234567890abcdef", true).unwrap();
        fs::write(a.join("outputs/sample.txt"), b"yes").unwrap();
        std::os::unix::fs::symlink(a.join("outputs/sample.txt"), b.join("files/link")).unwrap();
        assert_eq!(
            describe(&a).unwrap()["outputs"],
            json!({"count":1,"bytes":3})
        );
        assert_eq!(describe(&b).unwrap()["files"]["count"], 0);
        assert!(folder(&root, "../other", true).is_err());
        std::os::unix::fs::symlink(&a, root.join("3234567890abcdef")).unwrap();
        assert!(folder(&root, "3234567890abcdef", false).is_err());
        fs::remove_dir_all(root).unwrap();
    }
}
