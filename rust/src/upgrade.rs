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
    if cfg!(feature = "distribution") {
        "Pairkite.app/Contents/MacOS/Pairkite"
    } else {
        "Zoop Lab.app/Contents/MacOS/zoop"
    }
};
const PRODUCT: &str = if cfg!(feature = "distribution") {
    "app.windowharbor.desktop"
} else {
    "com.pairkite.zoop.lab"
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
fn authenticate(signed: &V, key: &VerifyingKey) -> Result<V> {
    let payload = string(&signed["payload"]);
    key.verify_strict(
        payload.as_bytes(),
        &Signature::from_slice(&STANDARD.decode(string(&signed["signature"]))?)?,
    )?;
    let body: V = serde_json::from_str(payload)?;
    ensure!(body["product"] == PRODUCT && body["target"] == TARGET && body["schema"] == 1);
    Ok(body)
}
fn verify(root: &Path, key: &VerifyingKey) -> Result<String> {
    ensure!(root.symlink_metadata()?.is_dir());
    let m = root.join(MANIFEST);
    let meta = m.symlink_metadata()?;
    ensure!(meta.is_file() && meta.len() <= 131072);
    let signed: V = serde_json::from_slice(&fs::read(&m)?)?;
    let body = authenticate(&signed, key)?;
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
        let app = root.join(EXE.split('/').next().unwrap());
        ensure!(
            std::process::Command::new("/usr/bin/codesign")
                .args([
                    "--verify",
                    "--deep",
                    "--strict",
                    &format!("-R=identifier \"{PRODUCT}\" and anchor apple generic")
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
        if let Some(v) = pointer(&updates, "staged.json")
            && pointer(&updates, "failed.json").as_ref() != Some(&v)
            && check(&updates.join(&v), Some(&v)).is_ok()
        {
            return Ok(v);
        }
        // Custom network profiles never contact the public service.
        if dir.join("network.json").try_exists()? {
            ensure!(
                serde_json::from_slice::<V>(&fs::read(dir.join("network.json"))?)? == json!({}),
                "No offline package. Custom networks require an offline update."
            );
        }
        return download(&updates, &key()?, FEED, platform);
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
    Ok(())
}
pub fn commit(dir: &Path, v: &str) -> Result<()> {
    ensure!(newer(v));
    let base = root(dir)?;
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
    let previous = pointer(base, "previous.json");
    if let Some(next) = pointer(base, "pending.json") {
        fs::remove_file(base.join("pending.json"))?;
        if active
            .as_ref()
            .is_none_or(|v| version(&next).unwrap() > version(v).unwrap())
            && run(&next).is_ok()
        {
            if let Some(old) = &active {
                ipc::save(&base.join("previous.json"), &json!(old))?;
            }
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
        if let Some(previous) = previous
            && version(&previous)? < version(&v)?
            && run(&previous).is_ok()
        {
            ipc::save(&base.join("active.json"), &json!(previous))?;
            return Ok(true);
        }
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
    // Both launcher and profile are locked. Only remove abandoned downloads
    // created by tempfile with our exact prefix, never incoming or installed trees.
    for entry in fs::read_dir(&base)?.flatten() {
        let name = entry.file_name();
        if name
            .to_str()
            .and_then(|s| s.strip_prefix(".fetch-"))
            .is_some_and(|suffix| {
                suffix.len() == 6 && suffix.bytes().all(|b| b.is_ascii_alphanumeric())
            })
            && entry.file_type().is_ok_and(|t| t.is_dir())
        {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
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
    let payload = json!({"schema":1,"product":PRODUCT,"version":"9.1.0","target":TARGET,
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
    ipc::save(&dir.join("active.json"), &json!("8.1.0"))?;
    ipc::save(&dir.join("pending.json"), &json!("9.0.0"))?;
    assert!(select(dir, |_| Ok(()))?);
    assert_eq!(pointer(dir, "previous.json").as_deref(), Some("8.1.0"));
    assert!(select(dir, |v| {
        ensure!(v == "8.1.0");
        Ok(())
    })?);
    assert_eq!(pointer(dir, "active.json").as_deref(), Some("8.1.0"));
    Ok(())
}

// The Lab channel is deliberately separate from Pairkite's Electron manifests.
const FEED: &str = if cfg!(feature = "distribution") {
    "https://github.com/shubham909090/Pairkite/releases/download/zoop-stable"
} else {
    "https://github.com/shubham909090/Pairkite/releases/download/zoop-lab"
};
fn safe_relative(name: &str) -> bool {
    name.len() <= 512
        && name.split('/').all(|s| {
            let stem = s.split('.').next().unwrap_or("").to_ascii_uppercase();
            !s.is_empty()
                && !s.ends_with([' ', '.'])
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_-. ()+".contains(&b))
                && !matches!(stem.as_str(), "CON" | "NUL" | "PRN" | "AUX")
                && !(stem.len() == 4
                    && (stem.starts_with("COM") || stem.starts_with("LPT"))
                    && stem.as_bytes()[3].is_ascii_digit())
        })
}
fn download(
    base: &Path,
    key: &VerifyingKey,
    feed: &str,
    trust: fn(&Path) -> Result<()>,
) -> Result<String> {
    use std::io::{Read, Write};
    // Match the provider already linked by iroh on both cross-compile targets.
    #[expect(
        deprecated,
        reason = "rustls 0.23 marks the ring provider deprecated for lack of PQ support"
    )]
    let _ = rustls::crypto::ring::default_provider().install_default();
    let local = cfg!(test) && feed.starts_with("http://127.0.0.1:");
    let client = reqwest::blocking::Client::builder()
        .https_only(!local)
        .no_proxy()
        .user_agent("Zoop-Desktop-Updater")
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(90))
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            let url = attempt.url();
            if attempt.previous().len() < 4
                && url.scheme() == "https"
                && url.port().is_none()
                && matches!(
                    url.host_str(),
                    Some(
                        "github.com"
                            | "release-assets.githubusercontent.com"
                            | "objects.githubusercontent.com"
                    )
                )
            {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }))
        .build()?;
    let get = |name: &str| -> Result<reqwest::blocking::Response> {
        let response = client.get(format!("{feed}/{name}")).send()?;
        ensure!(
            response.status() == reqwest::StatusCode::OK,
            "Update service unavailable"
        );
        Ok(response)
    };
    let mut bytes = vec![];
    get(&format!("zoop-{TARGET}.json"))?
        .take(131073)
        .read_to_end(&mut bytes)?;
    ensure!(bytes.len() <= 131072);
    let body = authenticate(&serde_json::from_slice(&bytes)?, key)?;
    let v = string(&body["version"]);
    version(v)?;
    if !newer(v) {
        return Ok(String::new());
    }
    let files = body["files"].as_object().context("Inventory")?;
    ensure!(files.contains_key(EXE) && files.len() <= 512);
    let mut total = 0;
    for (path, row) in files {
        let n = row["size"].as_u64().context("Size")?;
        let digest = string(&row["sha256"]);
        ensure!(
            safe_relative(path)
                && path != MANIFEST
                && n <= 300_000_000
                && digest.len() == 64
                && digest.bytes().all(|c| c.is_ascii_hexdigit())
        );
        total += n;
        ensure!(total <= 600_000_000);
    }
    let temp = tempfile::Builder::new()
        .prefix(".fetch-")
        .tempdir_in(base)?;
    let start = std::time::Instant::now();
    for (path, row) in files {
        ensure!(
            start.elapsed() < Duration::from_secs(300),
            "Download expired"
        );
        let file = temp.path().join(path);
        fs::create_dir_all(file.parent().unwrap())?;
        let mut output = fs::File::create_new(file)?;
        let hash = string(&row["sha256"]);
        let n = row["size"].as_u64().unwrap();
        let stream = get(&format!("zoop-{hash}.bin"))?;
        ensure!(stream.content_length().is_none_or(|s| s == n));
        ensure!(
            std::io::copy(&mut stream.take(n + 1), &mut output)? == n,
            "Interrupted download"
        );
        output.flush()?;
        output.sync_all()?;
        #[cfg(unix)]
        if Path::new(path).parent() == Path::new(EXE).parent() {
            use std::os::unix::fs::PermissionsExt;
            output.set_permissions(fs::Permissions::from_mode(0o755))?;
        }
    }
    fs::write(temp.path().join(MANIFEST), bytes)?;
    ensure!(verify(temp.path(), key)? == v);
    trust(temp.path())?;
    let dest = base.join(v);
    if dest.try_exists()? {
        ensure!(
            verify(&dest, key)? == v
                && fs::read(dest.join(MANIFEST))? == fs::read(temp.path().join(MANIFEST))?
        );
        trust(&dest)?;
    } else {
        fs::rename(temp.path(), &dest)?
    }
    ipc::save(&base.join("staged.json"), &json!(v))?;
    Ok(v.into())
}

#[test]
fn loopback_feed() -> Result<()> {
    use ed25519_dalek::{Signer, SigningKey};
    use std::{
        io::{Read, Write},
        net::TcpListener,
    };
    let secret = SigningKey::from_bytes(&rand::random());
    let hash = hex::encode(Sha256::digest(b"fixture"));
    for case in [
        "success",
        "corrupt",
        "interrupted",
        "traversal",
        "wrong-target",
        "wrong-product",
        "untrusted",
        "wrong-key",
        "current",
    ] {
        let tmp = tempfile::tempdir()?;
        let listener = TcpListener::bind("127.0.0.1:0")?;
        let url = format!("http://{}", listener.local_addr()?);
        let mut body = json!({"schema":1,"product":PRODUCT,"target":TARGET,"version":"9.2.0","files":{(EXE):{"size":7,"sha256":hash}}});
        match case {
            "traversal" => body["files"]["../escape"] = body["files"][EXE].clone(),
            "wrong-product" => body["product"] = json!("other"),
            "wrong-target" => body["target"] = json!("other"),
            "current" => body["version"] = json!("0.6.3"),
            _ => {}
        }
        let payload = body.to_string();
        let manifest=json!({"payload":payload,"signature":STANDARD.encode(secret.sign(payload.as_bytes()).to_bytes())}).to_string();
        let parts = match case {
            "wrong-product" | "current" | "traversal" | "wrong-target" | "wrong-key" => {
                vec![manifest]
            }
            "interrupted" => vec![manifest, "fix".into()],
            "corrupt" => vec![manifest, "corrupt".into()],
            _ => vec![manifest, "fixture".into()],
        };
        let server = std::thread::spawn(move || {
            for (i, part) in parts.iter().enumerate() {
                let (mut s, _) = listener.accept().unwrap();
                let mut request = [0; 2048];
                let _n = s.read(&mut request).unwrap();
                let size = if i == 0 { part.len() } else { 7 };
                write!(
                    s,
                    "HTTP/1.1 200 OK\r\nContent-Length: {size}\r\nConnection: close\r\n\r\n{part}"
                )
                .unwrap()
            }
        });
        let k = if case == "wrong-key" {
            key()?
        } else {
            secret.verifying_key()
        };
        let result = download(
            tmp.path(),
            &k,
            &url,
            if case == "untrusted" {
                |_| bail!("untrusted")
            } else {
                |_| Ok(())
            },
        );
        server.join().unwrap();
        if case == "success" {
            assert_eq!(result?, "9.2.0");
            assert_eq!(pointer(tmp.path(), "staged.json").as_deref(), Some("9.2.0"));
            assert!(!tmp.path().join("pending.json").exists());
        } else {
            if case == "current" {
                assert_eq!(result?, "")
            } else {
                assert!(result.is_err(), "{case}")
            }
            assert_eq!(fs::read_dir(tmp.path())?.count(), 0)
        }
    }
    Ok(())
}
