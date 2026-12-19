//! Private single-manager state. Readers see complete revisions. Never store prompts or raw probes.
use crate::{config, spaces};
use anyhow::{Result, ensure};
use serde::{Serialize, de::DeserializeOwned};
use std::{
    fs::{File, OpenOptions},
    io::{ErrorKind, Read, Write},
    os::{
        fd::AsRawFd,
        unix::fs::{MetadataExt, OpenOptionsExt},
    },
    path::Path,
};
use uuid::Uuid;
const MAX: u64 = 8 * 1024 * 1024;
fn check(f: &File) -> Result<()> {
    let m = f.metadata()?;
    // SAFETY: getuid has no preconditions.
    ensure!(
        m.is_file()
            && m.nlink() == 1
            && m.uid() == unsafe { libc::getuid() }
            && m.mode() & 0o077 == 0
            && m.len() <= MAX
    );
    Ok(())
}
fn open() -> OpenOptions {
    let mut o = OpenOptions::new();
    o.mode(0o600)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    o
}
fn load<T: DeserializeOwned + Default>(dir: &Path, file: &str) -> Result<T> {
    let f = match open().read(true).open(dir.join(file)) {
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(T::default()),
        other => other?,
    };
    check(&f)?;
    Ok(serde_json::from_reader(f.take(MAX))?)
}
pub fn read<T: DeserializeOwned + Default>(file: &str) -> Result<T> {
    let dir = config::directory()?.join("guide");
    if matches!(dir.symlink_metadata(),Err(e) if e.kind()==ErrorKind::NotFound) {
        return Ok(T::default());
    }
    load(&spaces::root("guide", false)?, file)
}
pub fn edit<T: Serialize + DeserializeOwned + Default, R>(
    file: &str,
    op: impl FnOnce(&mut T) -> Result<R>,
) -> Result<R> {
    let dir = spaces::root("guide", true)?;
    update(&dir, file, op)
}
pub(crate) fn update<T: Serialize + DeserializeOwned + Default, R>(
    dir: &Path,
    file: &str,
    op: impl FnOnce(&mut T) -> Result<R>,
) -> Result<R> {
    let lock = open()
        .write(true)
        .create(true)
        .truncate(false)
        .open(dir.join("update.lock"))?;
    check(&lock)?;
    // SAFETY: the descriptor remains open for the full transaction.
    ensure!(unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX) } == 0);
    let mut value: T = load(dir, file)?;
    let result = op(&mut value)?;
    let data = serde_json::to_vec(&value)?;
    ensure!(data.len() as u64 <= MAX);
    let tmp = dir.join(Uuid::new_v4().simple().to_string());
    let mut out = open().write(true).create_new(true).open(&tmp)?;
    out.write_all(&data)?;
    out.sync_all()?;
    std::fs::rename(tmp, dir.join(file))?;
    File::open(dir)?.sync_all()?;
    Ok(result)
}
