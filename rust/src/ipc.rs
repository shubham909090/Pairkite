use crate::*;
use subtle::ConstantTimeEq;
use tokio::time::timeout;
pub use zoop_client::private;
use zoop_client::{frame, send};
const FILE: &str = "agent-endpoint.json";
pub async fn call(r: V) -> Result<V> {
    zoop_client::call(&zoop_client::discover()?, r).await
}
pub fn save(path: &Path, data: &V) -> Result<()> {
    let mut f = tempfile::NamedTempFile::new_in(path.parent().context("Missing directory")?)?;
    serde_json::to_writer(&mut f, data)?;
    f.as_file().sync_all()?;
    f.persist(path)?;
    Ok(())
}
pub struct Endpoint {
    file: PathBuf,
    path: String,
    _lock: fs::File,
}
impl Drop for Endpoint {
    fn drop(&mut self) {
        if private(&self.file)
            .ok()
            .and_then(|b| serde_json::from_slice::<V>(&b).ok())
            .is_some_and(|v| v["path"] == self.path)
        {
            let _ = fs::remove_file(&self.file);
        }
        #[cfg(unix)]
        let _ = fs::remove_file(&self.path);
    }
}
pub async fn serve(app: App, dir: PathBuf) -> Result<Endpoint> {
    serve_with(dir, move |req| {
        let app = app.clone();
        async move { crate::agent(app, &req).await }
    })
    .await
}
pub(super) async fn serve_with<F, Fut>(dir: PathBuf, handler: F) -> Result<Endpoint>
where
    F: Fn(V) -> Fut + Send + Sync + Clone + 'static,
    Fut: std::future::Future<Output = Result<V>> + Send + 'static,
{
    let file = dir.join(FILE);
    let lock = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join("zoop.lock"))?;
    lock.try_lock().context("Profile in use")?;
    if file.try_exists()? {
        let ep: V = serde_json::from_slice(&private(&file)?)?;
        #[cfg(unix)]
        ensure!(
            std::os::unix::net::UnixStream::connect(string(&ep["path"])).is_err(),
            "Agent endpoint already active"
        );
        #[cfg(windows)]
        ensure!(
            matches!(tokio::net::windows::named_pipe::ClientOptions::new().open(string(&ep["path"])),Err(e) if e.kind()==std::io::ErrorKind::NotFound),
            "Agent endpoint already active"
        );
    }
    history::recover_transfers()?;
    let token = hex::encode(rand::random::<[u8; 32]>());
    let id = uuid::Uuid::new_v4();
    #[cfg(unix)]
    let path = format!("/tmp/windowharbor-{id}.sock");
    #[cfg(unix)]
    let listener = {
        use std::os::unix::fs::PermissionsExt;
        let l = tokio::net::UnixListener::bind(&path)?;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600))?;
        l
    };
    #[cfg(windows)]
    let path = format!(r"\\.\pipe\windowharbor-{id}");
    #[cfg(windows)]
    let mut listener = tokio::net::windows::named_pipe::ServerOptions::new()
        .first_pipe_instance(true)
        .reject_remote_clients(true)
        .create(&path)?;
    let endpoint = Endpoint {
        file,
        path: path.clone(),
        _lock: lock,
    };
    save(
        &endpoint.file,
        &json!({"token":token,"path":path,"pid":std::process::id()}),
    )?;
    tokio::spawn(async move {
        let limit = Arc::new(tokio::sync::Semaphore::new(32));
        loop {
            #[cfg(unix)]
            let Ok((mut stream, _)) = listener.accept().await else {
                break;
            };
            #[cfg(windows)]
            let mut stream = {
                if listener.connect().await.is_err() {
                    break;
                }
                let Ok(next) = tokio::net::windows::named_pipe::ServerOptions::new()
                    .reject_remote_clients(true)
                    .create(&path)
                else {
                    break;
                };
                std::mem::replace(&mut listener, next)
            };
            let Ok(permit) = limit.clone().try_acquire_owned() else {
                continue;
            };
            let handler = handler.clone();
            let token = token.clone();
            tokio::spawn(async move {
                let _guard = permit;
                let Ok(Ok(m)) = timeout(Duration::from_secs(5), frame(&mut stream, 1048576)).await
                else {
                    return;
                };
                let id = &m["id"];
                let result = if bool::from(token.as_bytes().ct_eq(string(&m["token"]).as_bytes())) {
                    handler(m["request"].clone()).await
                } else {
                    Err(anyhow!("Unauthorized"))
                };
                let v = match result {
                    Ok(v) => json!({"id":id,"ok":true,"result":v}),
                    Err(e) => json!({"id":id,"ok":false,"error":e.to_string()}),
                };
                let _ = timeout(Duration::from_secs(10), send(&mut stream, &v)).await;
            });
        }
    });
    Ok(endpoint)
}
#[cfg(unix)]
#[test]
fn reject_link_and_loose_file() {
    use std::os::unix::fs::{PermissionsExt, symlink};
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join("file");
    save(&f, &json!(1)).unwrap();
    assert!(private(&f).is_ok());
    let link = d.path().join("link");
    symlink(&f, &link).unwrap();
    assert!(private(&link).is_err());
    fs::set_permissions(&f, fs::Permissions::from_mode(0o644)).unwrap();
    assert!(private(&f).is_err());
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "run with qa-clients.mjs and packaged clients"]
async fn client_contracts() -> Result<()> {
    let home = tempfile::tempdir()?;
    let dir = home.path().join("Library/Application Support/Zoop Lab");
    fs::create_dir_all(&dir)?;
    let h = home.path().to_owned();
    let releases = std::sync::Arc::new(tokio::sync::Notify::new());
    let endpoint = serve_with(dir.clone(), move |r| {
        let signal = releases.clone();
        let mode = fs::read_to_string(h.join("mode")).unwrap_or_default();
        async move {
            if mode == "parallel" {
                if r["request"]["team"] == "claim" {
                    timeout(Duration::from_secs(2), signal.notified()).await?;
                } else {
                    signal.notify_one();
                }
                return Ok(r);
            }
            if mode == "echo" {
                return Ok(r);
            }
            let local = r["kind"] == "device";
            let req = if local { &r["command"] } else { &r };
            let role = if local { Role::Local } else { Role::Helper };
            let session = Session {
                role,
                owner: mode == "hold",
                paused: mode == "offline",
                grants: grants(&json!({"view":mode!="deny","interact":mode=="allow"})),
                ..Default::default()
            };
            if req["kind"] == "session" {
                return Ok(session.status(local));
            }
            let op = string(&req["request"]["op"]);
            session.authorize(role, op)?;
            ensure!(op == "windows", "Fixture has no desktop");
            Ok(json!({"ok":true,"windows":[{"windowId":"w-1","title":"Fixture"}]}))
        }
    })
    .await?;
    let native = std::env::var_os("ZOOP_CLIENT").context("ZOOP_CLIENT required")?;
    let status = tokio::process::Command::new("node")
        .arg("qa-clients.mjs")
        .arg(home.path())
        .arg(native)
        .env("HOME", home.path())
        .env("CFFIXED_USER_HOME", home.path())
        .env_remove("PAIRKITE_PROFILE")
        .status()
        .await?;
    ensure!(status.success());
    let result = zoop_client::call(&dir, json!({"kind":"session"})).await?;
    ensure!(result["connected"] == true);
    drop(endpoint);
    ensure!(!dir.join(FILE).exists());
    Ok(())
}
