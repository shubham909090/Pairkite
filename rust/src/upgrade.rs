// A release is an immutable, signed tree. The original installation remains
// the launcher and fallback. No package-supplied commands or installer scripts.
use crate::*;
use base64::{Engine, engine::general_purpose::STANDARD};
use ed25519_dalek::{Signature, VerifyingKey};
use sha2::{Digest, Sha256};
const TARGET: &str = if cfg!(windows) {
    "win32-x64"
} else {
    "darwin-arm64"
};
const EXE: &str = if cfg!(windows) {
    "zoop.exe"
} else {
    "Zoop Lab.app/Contents/MacOS/zoop"
};
const MANIFEST: &str = "zoop-release.json";
fn key() -> Result<VerifyingKey> {
    let k: V = serde_json::from_str(include_str!("../../src/main/updatePublicKey.json"))?;
    let der = STANDARD.decode(string(&k["pem"]).lines().nth(1).context("Key")?)?;
    Ok(VerifyingKey::from_bytes(der[12..].try_into()?)?)
}
fn version(v: &str) -> Result<semver::Version> {
    let n = semver::Version::parse(v)?;
    ensure!(n.pre.is_empty() && n.build.is_empty() && n.to_string() == v);
    Ok(n)
}
fn verify(root: &Path, key: &VerifyingKey) -> Result<String> {
    ensure!(root.symlink_metadata()?.is_dir());
    let m = root.join(MANIFEST);
    let meta = m.symlink_metadata()?;
    ensure!(meta.is_file() && meta.len() <= 131072);
    let signed: V = serde_json::from_slice(&fs::read(&m)?)?;
    let payload = string(&signed["payload"]);
    key.verify_strict(
        payload.as_bytes(),
        &Signature::from_slice(&STANDARD.decode(string(&signed["signature"]))?)?,
    )?;
    let body: V = serde_json::from_str(payload)?;
    ensure!(
        body["product"] == "com.pairkite.zoop.lab"
            && body["target"] == TARGET
            && body["schema"] == 1
    );
    let ver = string(&body["version"]);
    version(ver)?;
    let files = body["files"].as_object().context("Inventory")?;
    ensure!(files.contains_key(EXE) && files.len() <= 512);
    let mut seen = std::collections::HashSet::new();
    let mut dirs = vec![root.to_owned()];
    let mut count = 0;
    let mut total = 0;
    let mut budget = 1024;
    while let Some(dir) = dirs.pop() {
        for entry in fs::read_dir(dir)? {
            budget -= 1;
            ensure!(budget >= 0);
            let entry = entry?;
            let path = entry.path();
            if path == m {
                continue;
            }
            let meta = path.symlink_metadata()?;
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                ensure!(meta.file_attributes() & 0x400 == 0);
            }
            if meta.is_dir() {
                dirs.push(path);
                continue;
            }
            ensure!(meta.is_file());
            let name = path
                .strip_prefix(root)?
                .to_str()
                .context("Path")?
                .replace('\\', "/");
            ensure!(seen.insert(name.clone()), "Duplicate inventory entry");
            let row = files.get(&name).context("Unexpected file")?;
            ensure!(row["size"] == meta.len() && meta.len() <= 300_000_000);
            total += meta.len();
            ensure!(total <= 600_000_000);
            let mut hash = Sha256::new();
            ensure!(std::io::copy(&mut fs::File::open(path)?, &mut hash)? == meta.len());
            ensure!(
                hex::encode(hash.finalize()) == row["sha256"],
                "Artifact modified"
            );
            count += 1;
        }
    }
    ensure!(count == files.len());
    Ok(ver.to_owned())
}
fn platform(root: &Path) -> Result<()> {
    #[cfg(target_os = "macos")]
    {
        let app = root.join("Zoop Lab.app");
        ensure!(
            std::process::Command::new("/usr/bin/codesign")
                .args([
                    "--verify",
                    "--deep",
                    "--strict",
                    "-R=identifier \"com.pairkite.zoop.lab\" and anchor apple generic"
                ])
                .arg(&app)
                .status()?
                .success()
        );
        ensure!(
            std::process::Command::new("/usr/sbin/spctl")
                .args(["--assess", "--type", "execute"])
                .arg(app)
                .status()?
                .success()
        );
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let ok=std::process::Command::new(windows::powershell()?).creation_flags(0x08000000)
            .args(["-NoLogo","-NoProfile","-NonInteractive","-Command",
                "if ((Get-AuthenticodeSignature -LiteralPath $env:ZOOP_PACKAGE).Status -ne 'Valid') { exit 1 }"])
            .env("ZOOP_PACKAGE",root.join(EXE)).status()?;
        ensure!(ok.success());
    }
    Ok(())
}
fn check(tree: &Path, expected: Option<&str>) -> Result<String> {
    let version = verify(tree, &key()?)?;
    ensure!(expected.is_none_or(|s| s == version));
    platform(tree)?;
    Ok(version)
}
fn root(dir: &Path) -> Result<PathBuf> {
    let updates = dir.join("Updates");
    if !updates.try_exists()? {
        fs::create_dir(&updates)?
    }
    ensure!(updates.symlink_metadata()?.is_dir());
    Ok(updates)
}
fn newer(s: &str) -> bool {
    version(s).is_ok_and(|v| v > semver::Version::parse(VERSION).unwrap())
}
pub fn prepare(dir: &Path) -> Result<String> {
    let updates = root(dir)?;
    let incoming = updates.join("incoming");
    if !incoming.try_exists()? {
        let v = pointer(&updates, "staged.json")
            .context("No offline package. Place a signed release in Updates/incoming.")?;
        return check(&updates.join(&v), Some(&v));
    }
    let v = check(&incoming, None)?;
    ensure!(newer(&v), "Release must be newer than this version.");
    let dest = updates.join(&v);
    ensure!(!dest.try_exists()?, "Version already staged");
    fs::rename(&incoming, &dest)?;
    check(&dest, Some(&v))?;
    ipc::save(&updates.join("staged.json"), &json!(v))?;
    Ok(v)
}
pub fn apply(dir: &Path, v: &str) -> Result<()> {
    ensure!(newer(v));
    let base = root(dir)?;
    check(&base.join(v), Some(v))?;
    ipc::save(&base.join("pending.json"), &json!(v))
}
fn pointer(root: &Path, name: &str) -> Option<String> {
    let v: String = serde_json::from_slice(&ipc::private(&root.join(name)).ok()?).ok()?;
    newer(&v).then_some(v)
}
// Scope startup health to the exact spawned PID and its authenticated endpoint.
// A second launch while the profile is in use must never roll back a live app.
fn launch(dir: &Path, tree: &Path, version: &str) -> Result<()> {
    let mut child = std::process::Command::new(tree.join(EXE))
        .arg(format!("--user-data-dir={}", dir.display()))
        .spawn()?;
    let ready = (|| -> Result<()> {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()?;
        for _ in 0..150 {
            std::thread::sleep(Duration::from_millis(100));
            ensure!(child.try_wait()?.is_none(), "Updated app exited");
            let Ok(bytes) = ipc::private(&dir.join("agent-endpoint.json")) else {
                continue;
            };
            let info: V = serde_json::from_slice(&bytes)?;
            if info["pid"] != child.id() {
                continue;
            }
            let state = rt.block_on(async {
                tokio::time::timeout(
                    Duration::from_secs(2),
                    zoop_client::call(dir, json!({"kind":"session"})),
                )
                .await
            })??;
            ensure!(state["appVersion"] == version, "Unexpected release version");
            if state["uiReady"] == true && state["barReady"] == true {
                return Ok(());
            }
        }
        bail!("Updated UI unavailable")
    })();
    if ready.is_err() {
        let _ = child.kill();
        let _ = child.wait();
    }
    ready
}
fn select(base: &Path, mut run: impl FnMut(&str) -> Result<()>) -> Result<bool> {
    let active = pointer(base, "active.json");
    if let Some(next) = pointer(base, "pending.json") {
        fs::remove_file(base.join("pending.json"))?;
        if active
            .as_ref()
            .is_none_or(|v| version(&next).unwrap() > version(v).unwrap())
            && run(&next).is_ok()
        {
            ipc::save(&base.join("active.json"), &json!(next))?;
            return Ok(true);
        }
        ipc::save(&base.join("failed.json"), &json!(next))?;
    }
    if let Some(v) = active {
        if run(&v).is_ok() {
            return Ok(true);
        }
        ipc::save(&base.join("failed.json"), &json!(v))?;
        fs::remove_file(base.join("active.json"))?;
    }
    Ok(false)
}
pub fn bootstrap(dir: &Path) -> Result<bool> {
    let base = dir.join("Updates");
    if !base.try_exists()?
        || (std::env::current_exe()?.starts_with(base.canonicalize()?)
            && !base.join("pending.json").exists())
    {
        return Ok(false);
    }
    ensure!(base.symlink_metadata()?.is_dir());
    let gate = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(base.join("launch.lock"))?;
    gate.try_lock().context("Another startup in progress")?;
    let lock = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join("zoop.lock"))?;
    lock.try_lock().context("Profile in use")?;
    drop(lock);
    select(&base, |v| {
        let tree = base.join(v);
        check(&tree, Some(v))?;
        launch(dir, &tree, v)
    })
}
#[test]
fn signed_inventory_and_rollback() -> Result<()> {
    use ed25519_dalek::{Signer, SigningKey};
    let tmp = tempfile::tempdir()?;
    let dir = tmp.path();
    let tree = dir.join("incoming");
    let exe = tree.join(EXE);
    fs::create_dir_all(exe.parent().unwrap())?;
    fs::write(&exe, b"fixture")?;
    let secret = SigningKey::from_bytes(&rand::random());
    let payload =
        json!({"schema":1,"product":"com.pairkite.zoop.lab","version":"9.1.0","target":TARGET,
        "files":{(EXE):{"size":7,"sha256":hex::encode(Sha256::digest(b"fixture"))}}})
        .to_string();
    ipc::save(
        &tree.join(MANIFEST),
        &json!({"payload":payload,"signature":STANDARD.encode(secret.sign(payload.as_bytes()).to_bytes())}),
    )?;
    assert_eq!(verify(&tree, &secret.verifying_key())?, "9.1.0");
    assert!(verify(&tree, &key()?).is_err());
    fs::write(&exe, b"changed")?;
    assert!(verify(&tree, &secret.verifying_key()).is_err());
    ipc::save(&dir.join("active.json"), &json!("9.0.0"))?;
    ipc::save(&dir.join("pending.json"), &json!("9.1.0"))?;
    let mut attempts = vec![];
    assert!(select(dir, |v| {
        attempts.push(v.to_owned());
        ensure!(v == "9.0.0");
        Ok(())
    })?);
    assert_eq!(attempts, ["9.1.0", "9.0.0"]);
    assert!(!dir.join("pending.json").exists());
    assert!(!select(dir, |_| bail!("unhealthy"))?);
    assert!(!dir.join("active.json").exists());
    Ok(())
}
