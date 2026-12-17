// Import only a closed, explicitly selected backup into a new directory.
// Never migrate process locks, access grants, browser caches or credentials.
use crate::*;

fn copy_file(src: &Path, dst: &Path, limit: u64) -> Result<()> {
    use std::io::Read;
    let metadata = src.symlink_metadata()?;
    ensure!(
        metadata.is_file() && metadata.len() <= limit,
        "Invalid backup entry"
    );
    let mut opts = fs::OpenOptions::new();
    opts.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.custom_flags(libc::O_NOFOLLOW);
    }
    let mut file = opts.open(src)?.take(limit + 1);
    let mut temp = tempfile::NamedTempFile::new_in(dst.parent().context("Missing destination")?)?;
    let n = std::io::copy(&mut file, &mut temp)?;
    ensure!(n == metadata.len(), "Backup changed while copying");
    temp.as_file().sync_all()?;
    temp.persist_noclobber(dst)?;
    Ok(())
}
pub fn import(src: &Path, dst: &Path) -> Result<()> {
    ensure!(
        src.is_absolute()
            && dst.is_absolute()
            && src.symlink_metadata()?.is_dir()
            && !dst.try_exists()?,
        "Choose an absolute backup path and a new destination"
    );
    ensure!(
        !src.join("agent-endpoint.json").try_exists()?
            && !src.join("SingletonLock").try_exists()?,
        "Choose a closed backup"
    );
    let parent = dst.parent().context("Missing parent")?.canonicalize()?;
    ensure!(!parent.starts_with(src.canonicalize()?));
    let stage = tempfile::tempdir_in(parent)?;
    let old = src.join("History-v1");
    let network = src.join("network.json");
    ensure!(
        old.try_exists()? || network.try_exists()?,
        "No portable history or network settings"
    );
    if network.try_exists()? {
        copy_file(&network, &stage.path().join("network.json"), 32768)?
    }
    if old.try_exists()? {
        ensure!(old.symlink_metadata()?.is_dir());
        let new = stage.path().join("History-v1");
        fs::create_dir(&new)?;
        let media = regex::Regex::new(r"^Pairkite-[0-9a-f-]{36}\.(jpg|webm|mp4)$")?;
        for e in fs::read_dir(old)? {
            let e = e?;
            let id = e
                .file_name()
                .into_string()
                .map_err(|_| anyhow!("Invalid ID"))?;
            if !uuid::Uuid::parse_str(&id).is_ok_and(|v| v.to_string() == id) {
                continue;
            }
            ensure!(e.file_type()?.is_dir());
            let dir = new.join(&id);
            fs::create_dir(&dir)?;
            for file in fs::read_dir(e.path())? {
                let file = file?;
                let name = file
                    .file_name()
                    .into_string()
                    .map_err(|_| anyhow!("Invalid name"))?;
                let max = match name.as_str() {
                    "session.json" => 65536,
                    "activity.jsonl" => 16 * 1024 * 1024,
                    n if media.is_match(n) => 512 * 1024 * 1024,
                    _ => continue,
                };
                copy_file(&file.path(), &dir.join(name), max)?
            }
            let v: V = serde_json::from_slice(&fs::read(dir.join("session.json"))?)?;
            ensure!(
                v["id"] == id && v["name"].is_string() && v["started"].is_number(),
                "Invalid session"
            );
        }
    }
    ensure!(!dst.try_exists()?);
    fs::rename(stage.path(), dst)?;
    println!(
        "Imported portable files. Original backup retained. Import encrypted pairings separately or pair again."
    );
    Ok(())
}
#[cfg(unix)]
#[test]
fn backup() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let old = temp.path().join("WindowHarbor");
    fs::create_dir(&old)?;
    let new = temp.path().join("Zoop Lab");
    fs::write(old.join("network.json"), "{}")?;
    fs::write(old.join("devices.bin"), "opaque")?;
    import(&old, &new)?;
    ensure!(old.join("devices.bin").exists() && !new.join("devices.bin").exists());
    ensure!(import(&old, &new).is_err());
    fs::remove_file(old.join("network.json"))?;
    std::os::unix::fs::symlink(old.join("devices.bin"), old.join("network.json"))?;
    let bad = temp.path().join("bad");
    ensure!(import(&old, &bad).is_err() && !bad.exists());
    Ok(())
}
