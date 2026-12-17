use crate::*;
use portable_pty::{CommandBuilder, PtySize, native_pty_system};
use std::io::{Read, Write};
use tokio::sync::watch;

#[derive(Default)]
struct Output {
    bytes: Vec<u8>,
    truncated: bool,
}
pub struct Shell {
    #[cfg(windows)]
    _job: std::os::windows::io::OwnedHandle,
    id: String,
    child: Box<dyn portable_pty::Child + Send + Sync>,
    writer: std::sync::mpsc::SyncSender<Vec<u8>>,
    _master: Box<dyn portable_pty::MasterPty + Send>,
    out: Arc<Mutex<Output>>,
    last: std::time::Instant,
}
impl Drop for Shell {
    fn drop(&mut self) {
        if matches!(self.child.try_wait(), Ok(None)) {
            #[cfg(unix)]
            if let Some(pid) = self.child.process_id() {
                unsafe {
                    libc::kill(-(pid as i32), libc::SIGKILL);
                }
            }
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
}
impl Shell {
    pub fn expired(&self) -> bool {
        self.last.elapsed() >= Duration::from_secs(300)
    }
    fn open(project: Option<&Path>) -> Result<Self> {
        let pair = native_pty_system().openpty(PtySize {
            rows: 36,
            cols: 120,
            pixel_width: 0,
            pixel_height: 0,
        })?;
        #[cfg(windows)]
        let mut cmd = CommandBuilder::new(windows::powershell()?);
        #[cfg(windows)]
        cmd.args(["-NoProfile", "-NoLogo"]);
        #[cfg(unix)]
        let mut cmd = CommandBuilder::new("/bin/zsh");
        #[cfg(unix)]
        cmd.arg("-f");
        cmd.env_clear();
        for (k, v) in engine::command_environment(project) {
            cmd.env(k, v)
        }
        cmd.cwd(dirs::home_dir().context("No home")?);
        let mut reader = pair.master.try_clone_reader()?;
        let mut sink_writer = pair.master.take_writer()?;
        #[allow(unused_mut)]
        let mut child = pair.slave.spawn_command(cmd)?;
        #[cfg(windows)]
        let job = match child
            .process_id()
            .context("Missing process")
            .and_then(windows::contain)
        {
            Ok(job) => job,
            Err(e) => {
                let _ = child.kill();
                return Err(e);
            }
        };
        let (writer, rx) = std::sync::mpsc::sync_channel::<Vec<u8>>(1);
        std::thread::spawn(move || {
            while let Ok(data) = rx.recv() {
                if sink_writer.write_all(&data).is_err() {
                    break;
                }
            }
        });
        let out = Arc::new(Mutex::new(Output::default()));
        let sink = out.clone();
        std::thread::spawn(move || {
            let mut buf = [0; 4096];
            while let Ok(n) = reader.read(&mut buf) {
                if n == 0 {
                    break;
                }
                let mut out = sink.lock().unwrap();
                out.bytes.extend_from_slice(&buf[..n]);
                let len = out.bytes.len();
                if len > 65536 {
                    out.truncated = true;
                    out.bytes.drain(..len - 65536);
                }
            }
        });
        Ok(Self {
            #[cfg(windows)]
            _job: job,
            id: uuid::Uuid::new_v4().simple().to_string(),
            child,
            writer,
            _master: pair.master,
            out,
            last: std::time::Instant::now(),
        })
    }
}
pub async fn run(
    shell: &Mutex<Option<Shell>>,
    r: &V,
    cancel: &watch::Sender<bool>,
    project: Option<&Path>,
) -> Result<V> {
    let mut watch = cancel.subscribe();
    let action = string(&r["action"]);
    let id = {
        let mut state = shell.lock().unwrap();
        ensure!(!*watch.borrow());
        if state.as_ref().is_some_and(Shell::expired) {
            state.take();
        }
        if action == "open" {
            ensure!(state.is_none(), "Shell already open");
            *state = Some(Shell::open(project)?)
        }
        let s=state.as_mut().filter(|s|action=="open" || r["id"]==s.id)
            .context("Interactive terminal expired or closed. Inspect previous work before opening another. Do not replay commands.")?;
        match action {
            "close" => {
                state.take();
                return Ok(json!({"ok":true,"closed":true}));
            }
            "line" => {
                let line = string(&r["line"]);
                ensure!(line.len() <= 4000 && !line.chars().any(char::is_control));
                engine::validate_command(line)?;
                s.writer
                    .try_send(format!("{line}\r").into_bytes())
                    .map_err(|_| anyhow!("Terminal busy. Nothing was sent."))?
            }
            "interrupt" => s
                .writer
                .try_send(vec![3])
                .map_err(|_| anyhow!("Terminal busy. Close the shell."))?,
            "read" | "open" => {}
            _ => bail!("Invalid shell action"),
        };
        s.last = std::time::Instant::now();
        s.id.clone()
    };
    tokio::select! {_=watch.changed()=>bail!("Shell revoked"),_=tokio::time::sleep(Duration::from_millis(r["waitMs"].as_u64().unwrap_or(400).min(5000)))=>{}}
    let mut state = shell.lock().unwrap();
    let s = state
        .as_mut()
        .filter(|s| s.id == id)
        .context("Shell closed")?;
    let output = std::mem::take(&mut *s.out.lock().unwrap());
    let text = String::from_utf8_lossy(&output.bytes);
    let text = regex::Regex::new(r"\x1b\[[0-?]*[ -/]*[@-~]")?.replace_all(&text, "");
    let text: String = text
        .chars()
        .filter(|c| !c.is_control() || matches!(c, '\n' | '\t'))
        .collect();
    let exit = s.child.try_wait()?.map(|e| e.exit_code());
    if exit.is_some() {
        state.take();
    }
    Ok(
        json!({"ok":true,"id":id,"idleTimeoutMs":300000,"exitCode":exit,"output":text,"truncated":output.truncated}),
    )
}
