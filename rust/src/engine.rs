use crate::*;
use regex::Regex;
use std::collections::{HashSet, VecDeque};
use std::process::Stdio;
use std::time::Instant;
use tempfile::TempDir;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
    sync::{Mutex as AsyncMutex, Semaphore, watch},
};

// Keep only timings on a failed sequence. Never retain the controls or text in an error.
#[derive(Debug)]
pub struct BatchFailure {
    message: String,
    pub timing: V,
}
impl std::fmt::Display for BatchFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}
impl std::error::Error for BatchFailure {}
pub struct Engine {
    binary: PathBuf,
    pool: Semaphore,
    scopes: Mutex<HashMap<String, String>>,
    inventory: tokio::sync::RwLock<()>,
    reads: AsyncMutex<Option<(Instant, Vec<V>)>>,
    list_home: std::sync::OnceLock<TempDir>,
    #[cfg(test)]
    keyboard: fn(u32, usize) -> bool,
    input: AsyncMutex<()>,
    terminal: AsyncMutex<()>,
    windows: Mutex<VecDeque<(String, Arc<AsyncMutex<Window>>)>>,
    cancel: watch::Sender<bool>,
    shell: Mutex<Option<crate::shell::Shell>>,
}
#[derive(Default)]
struct Window {
    home: Option<TempDir>,
    refs: HashSet<String>,
    owner: Option<(u64, String)>,
}
impl Engine {
    pub fn new(binary: PathBuf) -> Self {
        Self {
            binary,
            pool: Semaphore::new(3),
            scopes: Default::default(),
            inventory: Default::default(),
            reads: Default::default(),
            list_home: Default::default(),
            #[cfg(test)]
            keyboard: system::keyboard_target,
            input: AsyncMutex::new(()),
            terminal: AsyncMutex::new(()),
            windows: Mutex::default(),
            cancel: watch::channel(false).0,
            shell: Mutex::default(),
        }
    }
    pub fn tick(&self) {
        let Ok(mut s) = self.shell.try_lock() else {
            return;
        };
        if s.as_ref().is_some_and(crate::shell::Shell::expired) {
            s.take();
        }
    }
    pub fn revoke(&self) {
        self.cancel.send_replace(true);
        if let Ok(mut s) = self.shell.try_lock() {
            s.take();
        }
    }
    pub fn check(&self) -> Result<()> {
        ensure!(
            system::safe() && !*self.cancel.borrow(),
            "Session changed. Do not replay."
        );
        Ok(())
    }
    pub async fn process(&self, mut cmd: Command, input: &str, terminal: bool) -> Result<V> {
        let start = Instant::now();
        let cap = if terminal { 65536 } else { 8 * 1024 * 1024 };
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        #[cfg(unix)]
        cmd.process_group(0);
        #[cfg(windows)]
        cmd.creation_flags(0x08000000);
        let mut change = self.cancel.subscribe();
        let mut child = {
            let active = self.cancel.borrow();
            ensure!(system::safe() && !*active, "Session revoked");
            cmd.spawn()?
        };
        let pid = child.id().context("Missing child")?;
        #[cfg(windows)]
        let job = windows::contain(pid)?;
        let mut stdin = child.stdin.take().unwrap();
        let mut out = child.stdout.take().unwrap();
        let mut err = child.stderr.take().unwrap();
        async fn drain(
            reader: &mut (impl tokio::io::AsyncRead + Unpin),
            cap: usize,
        ) -> Result<(String, bool)> {
            let mut buf = [0; 8192];
            let mut bytes = vec![];
            let mut truncated = false;
            loop {
                let n = reader.read(&mut buf).await?;
                if n == 0 {
                    break;
                }
                let take = n.min(cap - bytes.len());
                truncated |= take < n;
                bytes.extend_from_slice(&buf[..take])
            }
            Ok((String::from_utf8_lossy(&bytes).to_string(), truncated))
        }
        let io = async {
            let (a, b, c) =
                tokio::join!(drain(&mut out, cap), drain(&mut err, 65536), async move {
                    stdin.write_all(input.as_bytes()).await
                });
            c?;
            Ok::<_, anyhow::Error>((a?, b?))
        };
        tokio::pin!(io);
        let deadline = tokio::time::sleep(Duration::from_secs(if terminal { 60 } else { 25 }));
        tokio::pin!(deadline);
        let mut output = None;
        let status = loop {
            tokio::select! {
            biased;
            _=change.changed()=>break None,
            _=&mut deadline=>break None,
            v=&mut io,if output.is_none()=>output=Some(v),
            status=child.wait()=>break Some(status)
            }
        };
        #[cfg(unix)]
        unsafe {
            libc::kill(-(pid as i32), libc::SIGKILL);
        }
        #[cfg(windows)]
        drop(job);
        if status.is_none() {
            let _ = child.kill().await;
            bail!("Stopped or timed out. Check state before continuing.")
        }
        let status = status.unwrap()?;
        let ((stdout, trunc), (stderr, errtrunc)) = match output {
            Some(v) => v?,
            None => match tokio::time::timeout(Duration::from_millis(350), io).await {
                Ok(v) => v?,
                Err(_) if terminal => {
                    return Ok(
                        json!({"ok":true,"exitCode":status.code(),"stdout":"","stderr":"","stdoutTruncated":true,"stderrTruncated":true,"pipesHeld":true,"next":"Output unavailable. Inspect first. Do not replay."}),
                    );
                }
                Err(_) => bail!("Output held open. Inspect state. Do not replay."),
            },
        };
        self.check()?;
        if terminal {
            return Ok(
                json!({"ok":true,"exitCode":status.code(),"stdout":stdout,"stderr":stderr,"stdoutTruncated":trunc,"stderrTruncated":errtrunc,"timedOut":false,"durationMs":start.elapsed().as_millis()}),
            );
        }
        ensure!(!trunc, "Desktop output limit exceeded");
        let reply: V = serde_json::from_str(&stdout).context("Invalid desktop response")?;
        ensure!(
            reply["ok"] == true,
            "{} ({})",
            string(&reply["error"]["message"]),
            string(&reply["error"]["code"])
        );
        Ok(reply["data"].clone())
    }
    async fn desktop(&self, home: &Path, args: &[&str], input: &str) -> Result<V> {
        let mut cmd = Command::new(&self.binary);
        cmd.args(args)
            .env_clear()
            .envs(environment())
            .env("AGENT_DESKTOP_HOME", home)
            .current_dir(home);
        self.process(cmd, input, false).await
    }
    async fn list(&self, dir: &Path) -> Result<Vec<V>> {
        let data = self
            .desktop(dir, &["list-windows", "--timeout-ms=5000"], "")
            .await?;
        let list = data
            .as_array()
            .or_else(|| data["windows"].as_array())
            .context("Missing window list")?;
        let mut wins = vec![];
        for w in list {
            let Some(pid) = w["pid"].as_u64() else {
                continue;
            };
            if pid == 0 || pid == std::process::id() as u64 {
                continue;
            }
            #[cfg(unix)]
            if pid == unsafe { libc::getppid() } as u64 {
                continue;
            }
            let id = string(&w["id"]);
            if !valid_id(id) {
                continue;
            }
            let app = w.get("app_name").unwrap_or(&w["app"]);
            if matches!(
                string(app).to_lowercase().as_str(),
                "zoop" | "zoop lab" | "pairkite" | "pairkite.exe" | "zoop.exe"
            ) {
                continue;
            }
            let flag = |names: [&str; 2]| {
                names
                    .iter()
                    .find_map(|&name| w["state"][name].as_bool().or_else(|| w[name].as_bool()))
            };
            wins.push(json!({
                "pid": pid, "windowId": id, "title": clip(&w["title"]), "app": clip(app),
                "focused": flag(["is_focused", "focused"]),
                "minimized": flag(["minimized", "is_minimized"]),
                "accessible": flag(["accessible", "is_accessible"])
            }));
        }
        Ok(wins)
    }
    pub async fn exclusive(
        &self,
    ) -> (
        tokio::sync::MutexGuard<'_, ()>,
        tokio::sync::RwLockWriteGuard<'_, ()>,
    ) {
        let guard = self.input.lock().await;
        let exclusive = self.inventory.write().await;
        self.reads.lock().await.take();
        (guard, exclusive)
    }

    pub async fn live_windows(&self) -> Result<Vec<V>> {
        self.check()?;
        if self.list_home.get().is_none() {
            let _ = self.list_home.set(tempfile::tempdir()?);
        }
        self.list(self.list_home.get().unwrap().path()).await
    }

    // Share only an enumeration that was in flight when this read began.
    // Inputs always re-list independently, never through this path.
    async fn read_list(&self) -> Result<Vec<V>> {
        let requested = Instant::now();
        let mut current = self.reads.lock().await;
        self.check()?;
        if let Some((finished, rows)) = &*current
            && *finished > requested
        {
            return Ok(rows.clone());
        }
        let rows = self.live_windows().await?;
        *current = Some((Instant::now(), rows.clone()));
        Ok(rows)
    }
    async fn one(&self, r: &V) -> Result<V> {
        self.check()?;
        let op = string(&r["op"]);
        if op == "launch" {
            let app = string(&r["app"]);
            ensure!(
                Regex::new(r"^[\pL\pN][\pL\pN ._+&()'-]{0,95}$")?.is_match(app)
                    && !app.contains("..")
            );
            let name = match app.to_lowercase().as_str() {
                "chrome" => "Google Chrome",
                "zoop lab" | "zoop" | "pairkite" | "windowharbor" => bail!("Protected app"),
                _ => app,
            };
            #[cfg(windows)]
            {
                let target = name.to_owned();
                let path =
                    tokio::task::spawn_blocking(move || windows::installed(&target)).await??;
                self.check()?;
                return windows::launch(path, name);
            }
            #[cfg(unix)]
            {
                let paths: Vec<_> = [
                    "/Applications",
                    "/System/Applications",
                    "/System/Applications/Utilities",
                ]
                .iter()
                .map(|d| Path::new(d).join(format!("{name}.app")))
                .filter(|p| p.symlink_metadata().is_ok_and(|m| m.is_dir()))
                .collect();
                ensure!(paths.len() == 1, "Choose one installed app");
                let mut c = Command::new("/usr/bin/open");
                c.arg(&paths[0]).env_clear().envs(environment());
                let v = self.process(c, "", true).await?;
                ensure!(v["exitCode"] == 0);
                return Ok(json!({"ok":true,"app":app}));
            }
        }
        let _permit = self.pool.acquire().await?;
        if matches!(op, "windows" | "status" | "surface") {
            if op == "windows" {
                let mut wins = self.read_list().await?;
                wins.truncate(100);
                return Ok(json!({"ok":true,"windows":wins}));
            }
            let dir = tempfile::tempdir()?;
            if op == "surface" {
                let s = string(&r["surface"]);
                ensure!(matches!(
                    s,
                    "notification-center"
                        | "start-menu"
                        | "taskbar"
                        | "system-tray"
                        | "system-tray-overflow"
                        | "action-center"
                ));
                let d = self
                    .desktop(
                        dir.path(),
                        &["open-system-surface", "--surface", s, "--headed"],
                        "",
                    )
                    .await?;
                let id = string(&d["window"]["id"]);
                ensure!(
                    valid_id(id),
                    "Surface opened without a confirmed target. Inspect before continuing."
                );
                let windows = self.list(dir.path()).await?;
                let target = unique(&windows, id)?;
                ensure!(
                    !protected(target)
                        && d["window"].get("pid").is_none_or(|p| p == &target["pid"]),
                    "Surface changed"
                );
                return Ok(json!({"ok":true,"windowId":id,"window":target,"surface":s}));
            }
            let d = self.desktop(dir.path(), &["status"], "").await?;
            return Ok(
                json!({"ok":true,"platform":d["platform"],"version":d["version"],"permissions":d["permissions"],"desktopSession":d["session"]["state"]}),
            );
        }
        let reference = string(&r["ref"]);
        let by_ref = matches!(op, "click" | "rightClick" | "scroll" | "setValue");
        let (id, slot) = {
            let mut slots = self.windows.lock().unwrap();
            if by_ref {
                let sid = reference
                    .strip_prefix('@')
                    .and_then(|v| v.split_once(":e"))
                    .context("Bad reference (STALE_REF)")?
                    .0;
                let scopes = self.scopes.lock().unwrap();
                let key = scopes
                    .get(sid)
                    .context("Take a fresh snapshot (STALE_REF)")?;
                ensure!(
                    !key.is_empty(),
                    "Conflicting snapshot IDs (AMBIGUOUS_TARGET)"
                );
                slots
                    .iter()
                    .find(|(k, _)| k == key)
                    .cloned()
                    .context("Take a fresh snapshot (STALE_REF)")?
            } else {
                let id = string(&r["windowId"]);
                ensure!(valid_id(id), "Invalid window");
                if let Some((_, s)) = slots.iter().find(|(k, _)| k == id) {
                    (id.to_string(), s.clone())
                } else {
                    if slots.len() >= 16 {
                        let index = slots
                            .iter()
                            .position(|(_, s)| Arc::strong_count(s) == 1)
                            .context("Desktop busy")?;
                        slots.remove(index);
                    }
                    let item = (id.to_string(), Arc::new(AsyncMutex::new(Window::default())));
                    slots.push_back(item.clone());
                    item
                }
            }
        };
        let mut w = slot.lock().await;
        if by_ref {
            ensure!(
                w.refs.contains(reference),
                "Take a fresh snapshot (STALE_REF)"
            )
        }
        if w.home.is_none() {
            w.home = Some(tempfile::tempdir()?)
        }
        let home = w.home.as_ref().unwrap().path().to_owned();
        let wins = if op == "snapshot" {
            self.read_list().await?
        } else {
            self.list(&home).await?
        };
        let win = unique(&wins, &id)?;
        let owner = (
            win["pid"].as_u64().unwrap(),
            string(&win["app"]).to_string(),
        );
        if w.owner.as_ref().is_some_and(|o| o != &owner) {
            if op == "snapshot" {
                w.owner = None;
            }
            w.refs.clear();
            bail!("Window changed. Inspect again.")
        }
        if op != "snapshot" {
            ensure!(
                !protected(win),
                "Protected prompt. Hand control to the owner."
            );
        }
        w.owner = Some(owner.clone());
        let selector = format!("--window-id={id}");
        if op == "snapshot" {
            w.refs.clear();
            let timeout = if r["deep"] == true {
                "--timeout-ms=12000"
            } else {
                "--timeout-ms=8000"
            };
            let started = Instant::now();
            let mut retried = false;
            loop {
                let d = self
                    .desktop(
                        &home,
                        &[
                            "snapshot",
                            &selector,
                            "--max-depth=30",
                            if retried {
                                "--timeout-ms=1600"
                            } else {
                                timeout
                            },
                        ],
                        "",
                    )
                    .await?;
                let sid = string(&d["snapshot_id"]);
                ensure!(
                    (3..=64).contains(&sid.len())
                        && sid
                            .bytes()
                            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
                        && d["window"]["id"] == id
                        && d["window"].get("pid").is_none_or(|pid| pid == owner.0),
                    "Unproven window identity"
                );
                let after = self.read_list().await?;
                let again = unique(&after, &id)?;
                ensure!(again["pid"] == owner.0 && again["app"] == owner.1);
                {
                    let mut scopes = self.scopes.lock().unwrap();
                    ensure!(
                        scopes.len() < 65536,
                        "Snapshot budget exhausted. Start a new session."
                    );
                    if let Some(prior) = scopes.get_mut(sid) {
                        prior.clear();
                        bail!("Snapshot ID reused. Inspect again (AMBIGUOUS_TARGET)")
                    }
                    scopes.insert(sid.into(), id.clone());
                }
                let mut controls = vec![];
                flatten(
                    &d["tree"],
                    0,
                    &mut controls,
                    &mut w.refs,
                    if d["identity_unproven"] == true {
                        ""
                    } else {
                        sid
                    },
                    &string(&r["query"]).to_lowercase(),
                );
                // A backend may reuse a ref for two accessible items. Never dispatch
                // an action to either, even if the caller filtered out one label.
                for rf in duplicate_refs(&d["tree"]) {
                    w.refs.remove(rf);
                    for c in &mut controls {
                        if c["ref"] == rf {
                            c.as_object_mut().unwrap().remove("ref");
                            c["ambiguous"] = json!(true);
                        }
                    }
                }
                let thin = controls.is_empty()
                    || d["identity_unproven"] == true
                    || (browser(&owner.1)
                        && d["complete"] != true
                        && controls.iter().all(|c| {
                            matches!(
                                string(&c["role"]).to_ascii_lowercase().as_str(),
                                "toolbar" | "tab" | "menubar" | "window" | "group"
                            )
                        }));
                if thin
                    && !retried
                    && browser(&owner.1)
                    && d["complete"] != true
                    && d["identity_unproven"] != true
                    && started.elapsed() < Duration::from_secs(1)
                {
                    // One observation only. Reprove ownership after the delay and
                    // invalidate every ref from the partial response.
                    retried = true;
                    w.refs.clear();
                    tokio::time::sleep(Duration::from_millis(90)).await;
                    self.check()?;
                    let windows = self.read_list().await?;
                    let same = unique(&windows, &id)?;
                    ensure!(
                        same["pid"] == owner.0 && same["app"] == owner.1,
                        "Window changed while reading"
                    );
                    continue;
                }
                if thin {
                    w.refs.clear();
                    for c in &mut controls {
                        c.as_object_mut().unwrap().remove("ref");
                    }
                }
                return Ok(
                    json!({"ok":true,"batchVerify":true,"contentMissing":thin,"readRetried":retried,"next":if thin{"Check the exact window and refresh a scoped snapshot. Only use a fresh photo with approved screen sharing. Never guess a target."}else{"Use only refs from this snapshot."},"windowId":id,"snapshotId":sid,"title":win["title"],"app":win["app"],"complete":!thin&&d["complete"]==true&&controls.len()<600,"identityUnproven":d["identity_unproven"]==true,"controls":controls}),
                );
            }
        }
        let d = match op {
            "window" => {
                w.refs.clear();
                let act = string(&r["action"]);
                let command = match act {
                    "focus" => "focus-window",
                    "restore" | "minimize" => act,
                    _ => bail!("Invalid action"),
                };
                if act == "focus" && focused(&wins, win) {
                    return Ok(
                        json!({"ok":true,"window":win,"windowId":id,"action":act,"alreadyFocused":true}),
                    );
                }
                self.desktop(&home, &[command, &selector, "--headed"], "")
                    .await?;
                for ms in [0, 100, 220] {
                    tokio::time::sleep(Duration::from_millis(ms)).await;
                    let after = self.list(&home).await?;
                    let state = unique(&after, &id)?;
                    ensure!(
                        state["pid"] == owner.0 && state["app"] == owner.1,
                        "Window changed"
                    );
                    if (act == "focus" && focused(&after, state))
                        || (act != "focus" && state["minimized"] == (act == "minimize"))
                    {
                        return Ok(json!({"ok":true,"window":state,"windowId":id,"action":act}));
                    }
                }
                bail!("Window state unconfirmed. Do not replay.")
            }
            "press" => {
                let key = string(&r["key"]);
                ensure!(valid_key(key), "Unsupported shortcut");
                ensure!(!owner.1.is_empty() && win["minimized"] != true);
                if !focused(&wins, win) {
                    let mut foreground = wins.iter().filter(|w| w["focused"] == true);
                    ensure!(
                        foreground.next().is_some_and(|w| !protected(w))
                            && foreground.next().is_none(),
                        "Foreground ambiguous or protected. No key sent."
                    );
                    self.check()?;
                    w.refs.clear();
                    self.desktop(&home, &["focus-window", &selector, "--headed"], "")
                        .await?;
                    let after = self.list(&home).await?;
                    let target = unique(&after, &id)?;
                    ensure!(
                        target["pid"] == owner.0
                            && target["app"] == owner.1
                            && focused(&after, target)
                            && !protected(target),
                        "Target changed during focus. No key sent."
                    );
                }
                let pid = u32::try_from(owner.0)?;
                let wid = id
                    .strip_prefix("w-")
                    .context("Invalid window")?
                    .parse::<usize>()?;
                #[cfg(test)]
                let check = self.keyboard;
                #[cfg(not(test))]
                let check = system::keyboard_target;
                ensure!(
                    tokio::time::timeout(
                        Duration::from_secs(2),
                        tokio::task::spawn_blocking(move || check(pid, wid))
                    )
                    .await??,
                    "Keyboard focus or field safety unverified. No key sent. Leave private entry and approvals to the owner."
                );
                self.check()?;
                w.refs.clear();
                self.desktop(&home, &["press", key, &selector], "").await?
            }
            "click" | "rightClick" => {
                self.desktop(
                    &home,
                    &[
                        if op == "click" {
                            "click"
                        } else {
                            "right-click"
                        },
                        reference,
                        "--timeout-ms=5000",
                    ],
                    "",
                )
                .await?
            }
            "setValue" => {
                let text = r["text"].as_str().context("Invalid text")?;
                ensure!(text.len() <= 131072 && !text.contains('\0'));
                self.desktop(
                    &home,
                    &["set-value", reference, "--stdin", "--timeout-ms=5000"],
                    text,
                )
                .await?
            }
            "scroll" => {
                let dir = string(&r["direction"]);
                let n = r["amount"].as_u64().unwrap_or(3);
                ensure!(matches!(dir, "up" | "down" | "left" | "right") && (1..=30).contains(&n));
                self.desktop(
                    &home,
                    &[
                        "scroll",
                        reference,
                        "--direction",
                        dir,
                        "--amount",
                        &n.to_string(),
                    ],
                    "",
                )
                .await?
            }
            _ => bail!("Unsupported action"),
        };
        Ok(
            json!({"ok":true,"ref":reference,"windowId":id,"delivery":d["disposition"]["delivery"],"effect":d["effect"]}),
        )
    }
    pub async fn run(&self, r: &V) -> Result<V> {
        self.check()?;
        let op = string(&r["op"]);
        if op == "terminal" {
            let _guard = self.terminal.try_lock().context("Terminal busy")?;
            let command = string(&r["command"]);
            validate_command(command)?;
            #[cfg(windows)]
            {
                let mut cmd = Command::new(windows::powershell()?);
                cmd.args(["-NoProfile","-NonInteractive","-NoLogo","-Command","[Console]::InputEncoding=[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); & ([ScriptBlock]::Create([Console]::In.ReadToEnd())); if (!$?) { exit 1 }"]).env_clear().envs(environment()).current_dir(dirs::home_dir().context("No home")?);
                return self.process(cmd, command, true).await;
            }
            #[cfg(unix)]
            {
                let mut cmd = Command::new("/bin/zsh");
                cmd.args(["-f", "-s"])
                    .current_dir(dirs::home_dir().context("Home unavailable")?)
                    .env_clear()
                    .envs(environment());
                return self.process(cmd, command, true).await;
            }
        }
        if op == "shell" {
            return crate::shell::run(&self.shell, r, &self.cancel).await;
        }
        if matches!(op, "status" | "windows" | "snapshot") {
            let _reads = self.inventory.read().await;
            return self.one(r).await;
        }
        // A batch is one input turn. Its observations cannot share an inventory
        // with concurrent requests on either side of an action.
        let _guard = self.exclusive().await;
        if op != "batch" {
            return self.one(r).await;
        }
        let start = Instant::now();
        let steps = validate_batch(r)?;
        let mut results: Vec<V> = vec![];
        for (i, step) in steps.iter().enumerate() {
            let mut s = step.clone();
            let wait = string(&r["waitFor"]);
            if s["op"] == "snapshot" && !wait.is_empty() {
                s["query"] = json!(wait)
            }
            let read_start = Instant::now();
            let failure = |e: anyhow::Error, uncertain: bool| {
                let mut times: Vec<_> = results
                    .iter()
                    .map(|v| json!({"elapsedMs":v["elapsedMs"],"completedMs":v["completedMs"]}))
                    .collect();
                let end = start.elapsed().as_millis();
                times.push(json!({"elapsedMs":read_start.elapsed().as_millis(),"completedMs":end,"uncertain":uncertain}));
                anyhow!(BatchFailure {
                    message: format!(
                        "Step {} failed after {i} completed. Do not replay. {e}",
                        i + 1
                    ),
                    timing: json!({"results":times,"hostMs":end})
                })
            };
            let mut result = self.one(&s).await.map_err(|e| failure(e, false))?;
            if result["delivery"] == "unknown" && i + 1 < steps.len() {
                return Err(failure(anyhow!("Uncertain delivery. Check state."), true));
            }
            if s["op"] == "snapshot" && !wait.is_empty() {
                for delay in [90, 240] {
                    if result["controls"].as_array().is_some_and(|a| !a.is_empty()) {
                        break;
                    }
                    if read_start.elapsed() + Duration::from_millis(delay)
                        > Duration::from_millis(1500)
                    {
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(delay)).await;
                    result = self.one(&s).await.map_err(|e| failure(e, false))?
                }
            }
            result["elapsedMs"] = json!(read_start.elapsed().as_millis());
            result["completedMs"] = json!(start.elapsed().as_millis());
            results.push(result)
        }
        let mut result = json!({"ok":true,"results":results,"hostMs":start.elapsed().as_millis()});
        if r.get("waitFor").is_some() {
            result["observed"] = json!(
                results.last().unwrap()["controls"]
                    .as_array()
                    .is_some_and(|a| !a.is_empty())
            )
        }
        Ok(result)
    }
}
pub fn environment() -> impl Iterator<Item = (String, String)> {
    std::env::vars().filter(|(k, _)| {
        matches!(
            k.to_ascii_uppercase().as_str(),
            "PATH"
                | "HOME"
                | "USER"
                | "LOGNAME"
                | "LANG"
                | "TEMP"
                | "TMPDIR"
                | "TMP"
                | "SYSTEMROOT"
                | "USERPROFILE"
                | "LOCALAPPDATA"
                | "APPDATA"
                | "PROGRAMDATA"
                | "PROGRAMFILES"
                | "COMSPEC"
                | "WINDIR"
        )
    })
}
pub fn validate_command(s: &str) -> Result<()> {
    ensure!(
        !s.trim().is_empty()
            && s.len() <= 8000
            && !Regex::new(r"[\p{Cf}\p{Zl}\p{Zp}\p{Cc}&&[^\n\t]]")?.is_match(s),
        "Unsafe command text"
    );
    Ok(())
}
fn focused(wins: &[V], target: &V) -> bool {
    target["focused"] == true
        && target["minimized"] != true
        && wins.iter().filter(|w| w["focused"] == true).count() == 1
}
pub fn protected(w: &V) -> bool {
    let app = string(&w["app"]).to_lowercase();
    matches!(
        app.trim_end_matches(".exe"),
        "securityagent"
            | "security agent"
            | "authorizationhost"
            | "credentialsuibroker"
            | "credentialuibroker"
            | "consent"
            | "logonui"
            | "windows security"
            | "system settings"
            | "keychain access"
            | "passwords"
    ) || [
        "windows security",
        "user account control",
        "enter your password",
        "authentication required",
        "sign in to your account",
        "verify your identity",
    ]
    .iter()
    .any(|n| string(&w["title"]).to_lowercase().contains(n))
}
fn browser(app: &str) -> bool {
    matches!(
        app.to_lowercase().trim_end_matches(".exe"),
        "google chrome"
            | "chrome"
            | "microsoft edge"
            | "msedge"
            | "chromium"
            | "safari"
            | "brave"
            | "firefox"
    )
}
fn valid_key(key: &str) -> bool {
    static KEY: std::sync::LazyLock<Regex> = std::sync::LazyLock::new(|| {
        Regex::new(r"^(?:(?:ctrl|cmd|alt|shift|option)\+){0,3}(?:[a-z0-9]|f(?:[1-9]|1[0-2])|return|escape|tab|space|backspace|delete|up|down|left|right|home|end|pageup|pagedown)$").unwrap()
    });
    KEY.is_match(key)
}
pub fn validate_batch(r: &V) -> Result<&Vec<V>> {
    let a = r["steps"].as_array().context("Missing steps")?;
    ensure!((1..=12).contains(&a.len()) && r.to_string().len() <= 32768);
    for (i, s) in a.iter().enumerate() {
        let id = valid_id(string(&s["windowId"]));
        let reference = string(&s["ref"]);
        let valid_ref = reference
            .strip_prefix('@')
            .and_then(|v| v.rsplit_once(":e"))
            .is_some_and(|(sid, n)| {
                (3..=64).contains(&sid.len())
                    && sid
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
                    && (1..=7).contains(&n.len())
                    && n.bytes().all(|b| b.is_ascii_digit())
            });
        let final_read = i + 1 == a.len();
        ensure!(
            match string(&s["op"]) {
                "click" | "rightClick" => valid_ref,
                "setValue" =>
                    valid_ref
                        && s["text"]
                            .as_str()
                            .is_some_and(|v| v.len() <= 131072 && !v.contains('\0')),
                "scroll" =>
                    valid_ref
                        && matches!(string(&s["direction"]), "up" | "down" | "left" | "right")
                        && (1..=30).contains(&s["amount"].as_u64().unwrap_or(0)),
                "window" => id && matches!(string(&s["action"]), "focus" | "restore" | "minimize"),
                "press" => id && valid_key(string(&s["key"])),
                "snapshot" =>
                    id && final_read
                        && s.get("query").is_none_or(|q| q
                            .as_str()
                            .is_some_and(|v| !v.is_empty() && v.chars().count() <= 200)),
                "windows" => final_read,
                _ => false,
            },
            "Invalid batch step {}",
            i + 1
        );
    }
    if let Some(v) = r.get("waitFor") {
        ensure!(
            a.last().unwrap()["op"] == "snapshot"
                && a.last().unwrap().get("query").is_none()
                && a.last().unwrap()["deep"] != true
                && !string(v).trim().is_empty()
                && string(v).len() <= 200
        )
    }
    Ok(a)
}
fn valid_id(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 128
        && s.as_bytes()[0].is_ascii_alphanumeric()
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_.:-".contains(&b))
}
fn unique<'a>(wins: &'a [V], id: &str) -> Result<&'a V> {
    let mut m = wins.iter().filter(|v| v["windowId"] == id);
    let w = m.next().context("Window unavailable")?;
    ensure!(m.next().is_none(), "Ambiguous window");
    Ok(w)
}
fn clip(v: &V) -> String {
    string(v).chars().take(300).collect()
}
// Preserve the matched part of long accessible text, including non-ASCII content.
fn excerpt(text: &str, query: &str) -> String {
    let short: String = text.chars().take(300).collect();
    if short.len() == text.len() || query.is_empty() || short.to_lowercase().contains(query) {
        return short;
    }
    let folded = text.to_lowercase();
    let Some(offset) = folded.find(query) else {
        return short;
    };
    let mut bytes = 0;
    let start = text
        .chars()
        .take_while(|c| {
            bytes += c.to_lowercase().map(char::len_utf8).sum::<usize>();
            bytes <= offset
        })
        .count()
        .saturating_sub(45);
    let part: String = text.chars().skip(start).take(300).collect();
    if start > 0 {
        format!("…{part}")
    } else {
        part
    }
}
fn duplicate_refs(tree: &V) -> HashSet<&str> {
    let mut seen = HashSet::new();
    let mut repeated = HashSet::new();
    let mut nodes = vec![tree];
    while let Some(node) = nodes.pop() {
        if let Some(id) = node["ref_id"].as_str()
            && !seen.insert(id)
        {
            repeated.insert(id);
        }
        if let Some(children) = node["children"].as_array() {
            nodes.extend(children)
        }
    }
    repeated
}
#[test]
fn duplicated_targets() {
    let data = json!({"children":[{"ref_id":"@abc:e1"},{"ref_id":"@abc:e2","children":[{"ref_id":"@abc:e1"}]}]});
    assert_eq!(duplicate_refs(&data), HashSet::from(["@abc:e1"]));
}
fn flatten(
    n: &V,
    depth: u32,
    out: &mut Vec<V>,
    refs: &mut HashSet<String>,
    sid: &str,
    query: &str,
) {
    if depth > 32 || out.len() >= 600 {
        return;
    }
    let role = clip(&n["role"]);
    if [
        "protected",
        "is_protected",
        "is_secure",
        "is_password",
        "isPassword",
    ]
    .iter()
    .any(|k| n[*k] == true)
        || ["password", "secure", "protected"].iter().any(|k| {
            format!("{}{}{}", role, n["subrole"], n["states"])
                .to_lowercase()
                .contains(k)
        })
    {
        return;
    }
    let mut c = json!({"depth":depth,"role":role});
    for k in ["name", "value", "description"] {
        if !string(&n[k]).is_empty() {
            c[k] = json!(excerpt(string(&n[k]), query))
        }
    }
    let rf = string(&n["ref_id"]);
    if !sid.is_empty()
        && rf
            .strip_prefix(&format!("@{sid}:e"))
            .is_some_and(|s| (1..=7).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_digit()))
    {
        c["ref"] = json!(rf)
    }
    if ["ref", "name", "value"].iter().any(|k| c.get(k).is_some())
        && ["name", "value", "description"]
            .iter()
            .any(|k| string(&c[k]).to_lowercase().contains(query))
    {
        if c.get("ref").is_some() {
            refs.insert(rf.into());
        }
        for (key, to) in [("states", "states"), ("available_actions", "actions")] {
            if let Some(a) = n[key].as_array() {
                c[to] = json!(a.iter().take(12).map(clip).collect::<Vec<_>>())
            }
        }
        out.push(c)
    }
    if let Some(children) = n["children"].as_array() {
        for child in children {
            flatten(child, depth + 1, out, refs, sid, query)
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn boundaries() {
        for op in ["shell", "batch", "terminal", "visual", "launch", "windows"] {
            assert!(validate_batch(&json!({"steps":[{"op":op},{"op":"click"}]})).is_err())
        }
        assert!(validate_batch(&json!({"steps":vec![json!({"op":"press"});13]})).is_err());
        assert!(validate_command("echo \u{202e}").is_err());
        assert!(unique(&[json!({"windowId":"w"}), json!({"windowId":"w"})], "w").is_err())
    }
    #[test]
    fn query_in_long_text() {
        let text = "😀".repeat(999) + "Find me";
        assert!(!excerpt(&text, "").contains("Find me"));
        assert!(excerpt(&text, "find me").ends_with("Find me"));
    }
    #[test]
    fn privacy() {
        let mut out = vec![];
        let mut refs = HashSet::new();
        flatten(
            &json!({"children":[{"role":"SecureTextField","value":"hidden","ref_id":"@abc:e1"},{"name":"public","ref_id":"@abc:e2"}]}),
            0,
            &mut out,
            &mut refs,
            "abc",
            "",
        );
        assert_eq!(out.len(), 1);
        assert_eq!(refs, HashSet::from(["@abc:e2".into()]))
    }
    #[cfg(unix)]
    #[tokio::test]
    async fn stop_running() {
        let e = Engine::new("".into());
        let r = json!({"op":"terminal","command":"sleep 30"});
        let f = async {
            tokio::time::sleep(Duration::from_millis(60)).await;
            e.revoke()
        };
        let (result, _) = tokio::join!(e.run(&r), f);
        assert!(result.is_err());
        assert!(e.run(&r).await.is_err())
    }
}

#[cfg(unix)]
#[tokio::test]
async fn shell_backpressure() -> Result<()> {
    let engine = Engine::new("".into());
    let s = engine
        .run(&json!({"op":"shell","action":"open","waitMs":10}))
        .await?;
    let id = &s["id"];
    engine
        .run(&json!({"op":"shell","action":"line","id":id,"line":"sleep 20","waitMs":30}))
        .await?;
    let line = "x".repeat(3900);
    for _ in 0..10 {
        if engine
            .run(&json!({"op":"shell","action":"line","id":id,"line":line,"waitMs":0}))
            .await
            .is_err()
        {
            break;
        }
    }
    let t = Instant::now();
    engine.revoke();
    ensure!(t.elapsed() < Duration::from_secs(2));
    ensure!(engine.check().is_err());
    Ok(())
}

#[cfg(unix)]
#[tokio::test]
async fn snapshot_scoping_and_single_delivery() -> Result<()> {
    use std::os::unix::fs::PermissionsExt;
    let root = tempfile::tempdir()?;
    let script = root.path().join("desktop");
    fs::write(
        &script,
        r#"#!/bin/sh
case "$1" in
list-windows) echo '{"ok":true,"data":[{"id":"w-1","app_name":"Fixture","pid":987654,"state":{"is_focused":true}},{"id":"w-2","app_name":"Other","pid":987655}]}' ;;
snapshot)
  case "$2" in --window-id=w-1) n=1 ;; --window-id=w-2) n=2 ;; *) exit 1 ;; esac
  if test -e seen; then gen=B; else gen=A; fi
  touch seen
  printf '{"ok":true,"data":{"snapshot_id":"snap%s%s","window":{"id":"w-%s"},"tree":{"name":"Label","ref_id":"@snap%s%s:e1"}}}' "$n" "$gen" "$n" "$n" "$gen"
  ;;
click)
  if test -e clicked; then exit 1; fi
  touch clicked
  echo '{"ok":true,"data":{"disposition":{"delivery":"unknown"}}}' ;;
*) exit 1 ;;
esac
"#,
    )?;
    fs::set_permissions(&script, fs::Permissions::from_mode(0o700))?;
    let e = Engine::new(script);
    let r1 = json!({"op":"snapshot","windowId":"w-1"});
    let r2 = json!({"op":"snapshot","windowId":"w-2"});
    let (a, b) = tokio::try_join!(e.run(&r1), e.run(&r2))?;
    assert_eq!(a["controls"][0]["ref"], "@snap1A:e1");
    assert_eq!(b["controls"][0]["ref"], "@snap2A:e1");
    e.run(&r1).await?;
    assert!(
        e.run(&json!({"op":"click","ref":"@snap1A:e1"}))
            .await
            .is_err()
    );
    let batch = json!({"op":"batch","steps":[{"op":"click","ref":"@snap1B:e1"},{"op":"click","ref":"@snap2A:e1"}]});
    let err = e.run(&batch).await.unwrap_err();
    assert!(err.to_string().contains("Uncertain"));
    let timing = &err.downcast_ref::<BatchFailure>().unwrap().timing;
    assert!(timing["results"][0]["elapsedMs"].is_u64());
    assert_eq!(timing["results"][0]["uncertain"], true);
    assert!(!timing.to_string().contains("snap1B"));
    e.run(&json!({"op":"click","ref":"@snap2A:e1"})).await?;
    Ok(())
}

#[cfg(all(test, target_os = "macos"))]
#[path = "fixture.rs"]
mod fixture;
