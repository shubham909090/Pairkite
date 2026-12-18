use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use std::{path::PathBuf, process::Stdio};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, ChildStdout, Command},
    sync::{Mutex, watch},
    time::{Duration, timeout},
};
#[derive(Default)]
pub struct Pool {
    pub site: Option<String>,
    slots: [Mutex<Option<Worker>>; 4],
}
struct Worker {
    child: Option<Child>,
    input: Option<ChildStdin>,
    output: BufReader<ChildStdout>,
    _dir: tempfile::TempDir,
}
impl Drop for Worker {
    fn drop(&mut self) {
        self.input.take();
        if let Some(mut child) = self.child.take() {
            tauri::async_runtime::spawn(async move {
                // EOF closes Chrome's private pipes and the disposable profile.
                let _ = timeout(Duration::from_secs(3), child.wait()).await;
            });
        }
    }
}
pub fn node() -> Result<PathBuf> {
    let paths = if cfg!(windows) {
        vec![PathBuf::from(r"C:\Program Files\nodejs\node.exe")]
    } else {
        vec![
            PathBuf::from("/opt/homebrew/bin/node"),
            PathBuf::from("/usr/local/bin/node"),
        ]
    };
    #[cfg(target_os = "macos")]
    let mut paths = paths;
    #[cfg(target_os = "macos")]
    if let Some(home) = dirs::home_dir() {
        let nvm = home.join(".nvm/versions/node");
        if let Ok(entries) = nvm.read_dir() {
            let mut versions: Vec<_> = entries
                .flatten()
                .filter_map(|e| {
                    let name = e.file_name().into_string().ok()?;
                    let nums = name
                        .strip_prefix('v')?
                        .split('.')
                        .map(|n| n.parse::<u32>().ok())
                        .collect::<Option<Vec<_>>>()?;
                    (nums.len() == 3 && nums[0] >= 22).then_some((nums, e.path().join("bin/node")))
                })
                .collect();
            versions.sort_unstable_by(|a, b| b.0.cmp(&a.0));
            paths.extend(versions.into_iter().map(|(_, p)| p));
        }
    }
    paths
        .into_iter()
        .find(|p| p.is_file())
        .context("Install Node.js 22 or newer to use test browsers on this host.")
}
impl Worker {
    fn new() -> Result<Self> {
        let dir = tempfile::tempdir()?;
        let file = dir.path().join("web.mjs");
        std::fs::write(&file, include_bytes!("../bin/web.mjs"))?;
        let mut cmd = Command::new(node()?);
        #[cfg(windows)]
        cmd.creation_flags(0x08000000);
        let mut child = cmd
            .arg(&file)
            .env_clear()
            .envs(crate::engine::environment())
            .current_dir(dir.path())
            .kill_on_drop(true)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?;
        Ok(Self {
            input: child.stdin.take(),
            output: BufReader::new(child.stdout.take().unwrap()),
            child: Some(child),
            _dir: dir,
        })
    }
    async fn call(&mut self, site: &str, r: &Value) -> Result<Value> {
        let mut msg = serde_json::to_vec(&json!({"site":site,"request":r}))?;
        ensure!(msg.len() <= 32768);
        msg.push(b'\n');
        self.input.as_mut().unwrap().write_all(&msg).await?;
        let mut line = String::new();
        (&mut self.output)
            .take(512 * 1024)
            .read_line(&mut line)
            .await?;
        ensure!(
            line.ends_with('\n'),
            "Test browser stopped. Check Node.js and Chrome."
        );
        Ok(serde_json::from_str(&line)?)
    }
}
impl Pool {
    pub fn stop(&self) {
        for slot in &self.slots {
            if let Ok(mut s) = slot.try_lock() {
                s.take();
            }
        }
    }
    pub async fn run(&self, r: &Value, mut cancel: watch::Receiver<bool>) -> Result<Value> {
        let site = self
            .site
            .as_ref()
            .context("The owner must enable Test browsers and give control back.")?;
        let slot = r["slot"].as_u64().unwrap_or_default();
        ensure!((1..=4).contains(&slot));
        let mut lane = self.slots[slot as usize - 1]
            .try_lock()
            .context("Browser busy")?;
        ensure!(!*cancel.borrow(), "Session changed");
        if r["action"] == "close" {
            lane.take();
            return Ok(json!({"ok":true,"closed":true}));
        }
        let mut w = if r["action"] == "open" {
            ensure!(lane.is_none(), "Browser already open");
            Worker::new()?
        } else {
            lane.take().context("Open the browser first.")?
        };
        let msg = tokio::select! {
            biased;
            _=cancel.changed()=>bail!("Session changed"),
            res=timeout(Duration::from_secs(32),w.call(site,r))=>res.context("Browser stopped. Check the outcome before continuing.")??
        };
        ensure!(!*cancel.borrow(), "Session changed");
        if msg.get("result").is_some() || r["action"] != "open" {
            *lane = Some(w)
        }
        if let Some(err) = msg["error"].as_str() {
            bail!("{err}")
        }
        Ok(msg["result"].clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    #[ignore = "requires installed Chrome and Node.js"]
    async fn embedded_browser_worker() -> Result<()> {
        let server = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let pool = Pool {
            site: Some(format!("http://{}/", server.local_addr()?)),
            ..Pool::default()
        };
        let serving = tokio::spawn(async move {
            while let Ok((mut socket, _)) = server.accept().await {
                tokio::spawn(async move {
                    let mut buf = [0u8; 4096];
                    if socket.read(&mut buf).await.is_ok() {
                        let _=socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nConnection: close\r\n\r\n<title>Local fixture</title><button>Choose</button>").await;
                    }
                });
            }
        });
        let (tx, rx) = watch::channel(false);
        let req = |action: &str| json!({"op":"web","slot":1,"action":action});
        let open = pool.run(&req("open"), rx.clone()).await?;
        assert_eq!(open["title"], "Local fixture");
        assert_eq!(
            pool.run(&req("read"), rx.clone()).await?["controls"][0]["name"],
            "Choose"
        );
        assert_eq!(pool.run(&req("close"), rx.clone()).await?["closed"], true);
        tx.send_replace(true);
        assert!(pool.run(&req("open"), rx).await.is_err());
        serving.abort();
        Ok(())
    }
}
