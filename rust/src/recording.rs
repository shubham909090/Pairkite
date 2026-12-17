use crate::*;
use base64::{Engine, engine::general_purpose::STANDARD};
use std::io::Write;
use tempfile::NamedTempFile;
const WEBM: &[u8] = &[0x1a, 0x45, 0xdf, 0xa3];
const PHOTO: &[u8] = &[0xff, 0xd8, 0xff];
fn handle(v: &V) -> Result<String> {
    let id = string(v);
    ensure!(
        id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit()),
        "Invalid media handle"
    );
    Ok(id.into())
}
fn chunk(v: &V, limit: usize) -> Result<Vec<u8>> {
    let data = v["data"].as_str().context("Missing capture")?;
    ensure!(data.len() <= limit);
    Ok(STANDARD.decode(data)?)
}
async fn send(app: &App, epoch: u64, r: V) -> Result<V> {
    let state = app.state::<State>();
    let (remote, engine) = {
        let mut c = state.lock().unwrap();
        ensure!(c.epoch == epoch, "Session changed");
        let role = c.s.role;
        ensure!(matches!(role, Role::Local | Role::Helper));
        c.s.authorize(role, "visual")?;
        let turn = c.s.turn.clone();
        let p = if role == Role::Helper {
            Some(c.ask(app, "helper:request", json!({"request":r,"turn":turn}))?)
        } else {
            None
        };
        (p, c.engine.clone())
    };
    let v = if let Some(p) = remote {
        wait(app, p, if r["action"] == "clip" { 25 } else { 12 }).await?
    } else {
        capture::host(app, &r, epoch, &engine).await?
    };
    ensure!(state.lock().unwrap().epoch == epoch);
    Ok(v)
}
pub async fn receive(app: &App, role: Role, r: &V) -> Result<V> {
    let state = app.state::<State>();
    let epoch = {
        let c = state.lock().unwrap();
        c.s.authorize(role, "visual")?;
        c.epoch
    };
    let action = string(&r["action"]);
    if let Some(cmd) = action.strip_prefix("record-") {
        return command(app, role, cmd).await;
    }
    ensure!(matches!(action, "photo" | "point" | "clip"));
    let mut clean = r.clone();
    clean.as_object_mut().unwrap().remove("savePhoto");
    let first = send(app, epoch, clean).await?;
    if action == "point" {
        return Ok(first);
    }
    let id = handle(&first["frame"])?;
    let photo = action == "photo";
    let mut bytes = chunk(&first, if photo { 800000 } else { 262144 })?;
    let mut result = json!({"ok":true});
    if photo {
        ensure!(
            bytes.starts_with(PHOTO)
                && ["width", "height"]
                    .iter()
                    .all(|k| (1..=1920).contains(&first[*k].as_u64().unwrap_or(0)))
        );
        result = json!({"ok":true,"frame":id,"width":first["width"],"height":first["height"],"clickable":first["clickable"]==true,"windowId":first["windowId"],"jpeg":first["data"]})
    } else {
        let count = first["parts"].as_u64().context("Missing clip length")?;
        ensure!((1..=22).contains(&count) && bytes.starts_with(WEBM));
        for i in 1..count {
            let next = send(
                app,
                epoch,
                json!({"op":"visual","action":"part","frame":id,"index":i}),
            )
            .await?;
            bytes.extend(chunk(&next, 262144)?);
            ensure!(bytes.len() <= 4194304)
        }
    }
    result["bytes"] = json!(bytes.len());
    let c = state.lock().unwrap();
    ensure!(epoch == c.epoch);
    if !photo || r["savePhoto"] == true {
        let dir = if role == Role::Local {
            dirs::download_dir()
                .context("Downloads unavailable")?
                .join("Zoop")
        } else {
            c.history.media()?
        };
        fs::create_dir_all(&dir)?;
        ensure!(dir.symlink_metadata()?.is_dir());
        let path = dir.join(format!(
            "Pairkite-{}.{}",
            uuid::Uuid::new_v4(),
            if photo { "jpg" } else { "webm" }
        ));
        let mut file = NamedTempFile::new_in(dir)?;
        file.write_all(&bytes)?;
        file.persist_noclobber(&path)?;
        result["path"] = json!(path);
    }
    let _ = c.history.log(action, true);
    Ok(result)
}
struct Movie {
    id: u64,
    frame: String,
    path: PathBuf,
    file: NamedTempFile,
    bytes: usize,
    start: u64,
    paused: Option<u64>,
    held: u64,
    stop: Option<u64>,
    next: u64,
}
#[derive(Default)]
pub struct Recorder {
    active: Option<Movie>,
    last: V,
}
impl Recorder {
    fn status(&self) -> V {
        if let Some(m) = &self.active {
            return json!({"recording":true,"paused":m.paused.is_some(),"bytes":m.bytes,"elapsedMs":m.paused.unwrap_or_else(now).saturating_sub(m.start+m.held)});
        }
        if self.last.is_object() {
            self.last.clone()
        } else {
            json!({"recording":false,"bytes":0,"elapsedMs":0})
        }
    }
    pub fn handoff(&mut self, app: &App, held: bool) {
        let Some(m) = &mut self.active else { return };
        if m.frame.is_empty() || m.stop.is_some() {
            self.finish(app, true);
            return;
        }
        if held {
            m.paused.get_or_insert_with(now);
        } else if let Some(t) = m.paused.take() {
            m.held += now().saturating_sub(t)
        }
        emit(app, "video:state", self.status())
    }
    pub fn finish(&mut self, app: &App, interrupted: bool) {
        let mut status = self.status();
        let Some(m) = self.active.take() else { return };
        let saved = m.bytes > 0 && m.file.persist_noclobber(&m.path).is_ok();
        if saved {
            status["path"] = json!(m.path)
        }
        status["recording"] = json!(false);
        status["paused"] = json!(false);
        status["interrupted"] = json!(interrupted || !saved);
        self.last = status;
        emit(app, "video:state", self.last.clone())
    }
    fn append(&mut self, v: &V) -> Result<bool> {
        let m = self.active.as_mut().context("Recording stopped")?;
        ensure!(m.next <= 10000 && v["index"] == m.next && v["done"].is_boolean());
        let data = chunk(v, 262144)?;
        ensure!(
            data.is_empty() || m.bytes > 0 || data.starts_with(WEBM),
            "Unexpected video format"
        );
        ensure!(m.bytes + data.len() <= 512 * 1024 * 1024);
        m.file.write_all(&data)?;
        m.bytes += data.len();
        m.next += 1;
        Ok(v["done"] == true)
    }
}
pub async fn command(app: &App, role: Role, action: &str) -> Result<V> {
    let state = app.state::<State>();
    let (epoch, id, req) = {
        let mut c = state.lock().unwrap();
        ensure!(matches!(role, Role::Local | Role::Helper));
        c.s.authorize(role, "visual")?;
        match action {
            "status" => return Ok(c.recorder.status()),
            "start" => {
                ensure!(c.recorder.active.is_none(), "Already recording");
                let dir = c.history.media()?;
                c.seq += 1;
                let id = c.seq;
                c.recorder.active = Some(Movie {
                    id,
                    frame: String::new(),
                    path: dir.join(format!("Pairkite-{}.webm", uuid::Uuid::new_v4())),
                    file: NamedTempFile::new_in(dir)?,
                    bytes: 0,
                    start: now(),
                    paused: None,
                    held: 0,
                    stop: None,
                    next: 0,
                });
                (c.epoch, id, json!({"op":"visual","action":"beginVideo"}))
            }
            "stop" => {
                let epoch = c.epoch;
                let Some(m) = &mut c.recorder.active else {
                    return Ok(c.recorder.status());
                };
                ensure!(m.stop.is_none() && !m.frame.is_empty());
                m.stop = Some(now());
                (
                    epoch,
                    m.id,
                    json!({"op":"visual","action":"endVideo","frame":m.frame}),
                )
            }
            _ => bail!("Invalid recording command"),
        }
    };
    let result = send(app, epoch, req).await;
    {
        let mut c = state.lock().unwrap();
        if c.recorder.active.as_ref().is_none_or(|m| m.id != id) {
            ensure!(action == "stop");
            return Ok(c.recorder.status());
        }
        let result = result.and_then(|v| {
            if action == "start" {
                handle(&v["frame"])
            } else {
                Ok(String::new())
            }
        });
        let frame = match result {
            Ok(v) => v,
            Err(e) => {
                c.recorder.finish(app, true);
                return Err(e);
            }
        };
        if action == "start" {
            c.recorder.active.as_mut().unwrap().frame = frame;
            emit(app, "video:state", c.recorder.status());
            tokio::spawn(pull(app.clone(), id));
            return Ok(c.recorder.status());
        }
    }
    for _ in 0..150 {
        tokio::time::sleep(Duration::from_millis(100)).await;
        let c = state.lock().unwrap();
        if c.recorder.active.as_ref().is_none_or(|m| m.id != id) {
            return Ok(c.recorder.status());
        }
    }
    let mut c = state.lock().unwrap();
    if c.recorder.active.as_ref().is_some_and(|m| m.id == id) {
        c.recorder.finish(app, true)
    }
    Ok(c.recorder.status())
}
async fn pull(app: App, id: u64) {
    let state = app.state::<State>();
    loop {
        tokio::time::sleep(Duration::from_millis(40)).await;
        let (epoch, r) = {
            let mut c = state.lock().unwrap();
            let Some(m) = c.recorder.active.as_ref().filter(|m| m.id == id) else {
                return;
            };
            if now().saturating_sub(m.start) > 3610000 {
                c.recorder.finish(&app, true);
                return;
            }
            if m.paused.is_some() {
                continue;
            }
            (
                c.epoch,
                json!({"op":"visual","action":"readVideo","frame":m.frame,"index":m.next}),
            )
        };
        let result = send(&app, epoch, r).await;
        let mut c = state.lock().unwrap();
        if c.recorder.active.as_ref().is_none_or(|m| m.id != id) {
            return;
        }
        if c.epoch != epoch {
            continue;
        }
        match result.and_then(|v| c.recorder.append(&v)) {
            Ok(false) => {}
            r => {
                c.recorder.finish(&app, r.is_err());
                return;
            }
        }
    }
}

#[test]
fn ordered_transfer() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let mut recorder = Recorder {
        active: Some(Movie {
            id: 1,
            frame: "f".into(),
            path: tmp.path().join("test.webm"),
            file: NamedTempFile::new_in(tmp.path())?,
            bytes: 0,
            start: now(),
            paused: None,
            held: 0,
            stop: None,
            next: 0,
        }),
        last: V::Null,
    };
    assert!(
        recorder
            .append(&json!({"index":1,"data":"AAAA","done":false}))
            .is_err()
    );
    assert!(
        recorder
            .append(&json!({"index":0,"data":"AAAA","done":false}))
            .is_err()
    );
    let bytes = if let Some(path) = std::env::var_os("ZOOP_TEST_WEBM") {
        fs::read(path)?
    } else {
        WEBM.to_vec()
    };
    let chunks = bytes.chunks(192 * 1024);
    let total = chunks.len();
    for (i, part) in chunks.enumerate() {
        let last = i + 1 == total;
        let packet = json!({"index":i,"data":STANDARD.encode(part),"done":last});
        assert_eq!(recorder.append(&packet)?, last);
        assert!(recorder.append(&packet).is_err())
    }
    let m = recorder.active.take().unwrap();
    ensure!(fs::read(m.file.path())? == bytes);
    if std::env::var_os("ZOOP_TEST_WEBM").is_some() {
        let status = std::process::Command::new("ffmpeg")
            .args(["-nostdin", "-v", "error", "-xerror", "-i"])
            .arg(m.file.path())
            .args(["-f", "null", "-"])
            .status()?;
        ensure!(status.success(), "Playback decode failed");
    }
    Ok(())
}
