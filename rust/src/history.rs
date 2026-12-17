use crate::*;
use std::io::Write;
#[derive(Default)]
pub struct History {
    current: Option<V>,
    share: Option<(String, u64)>,
}
fn root() -> Result<PathBuf> {
    let path = profile()?.join("History-v1");
    if !path.try_exists()? {
        fs::create_dir(&path)?
    }
    ensure!(path.symlink_metadata()?.is_dir());
    Ok(path)
}
fn dir(id: &str) -> Result<PathBuf> {
    ensure!(uuid::Uuid::parse_str(id)?.to_string() == id);
    let path = root()?.join(id);
    ensure!(path.symlink_metadata()?.is_dir());
    Ok(path)
}
fn header(id: &str) -> Result<V> {
    let p = dir(id)?.join("session.json");
    ensure!(p.symlink_metadata()?.is_file());
    let mut s: V = serde_json::from_slice(&fs::read(p)?)?;
    ensure!(s["id"] == id && s["name"].is_string() && s["started"].is_number());
    s["interrupted"] = json!(s["ended"].is_null());
    Ok(s)
}
// Called only after acquiring the exclusive profile lock. Do not follow
// links, remove arbitrary temporary files, or touch exports outside History.
pub fn recover_transfers() -> Result<()> {
    let partial = regex::Regex::new(r"^\.zoop-transfer-[A-Za-z0-9]{24}\.part$")?;
    for entry in fs::read_dir(root()?)? {
        let entry = entry?;
        if !entry.file_type()?.is_dir() || header(&entry.file_name().to_string_lossy()).is_err() {
            continue;
        }
        for f in fs::read_dir(entry.path())? {
            let f = f?;
            if f.file_type()?.is_file() && partial.is_match(&f.file_name().to_string_lossy()) {
                fs::remove_file(f.path())?;
            }
        }
    }
    Ok(())
}
impl History {
    pub fn media(&self) -> Result<PathBuf> {
        dir(string(
            &self.current.as_ref().context("History unavailable")?["id"],
        ))
    }
    pub fn begin(&mut self, name: &str) -> Result<()> {
        self.end()?;
        let id = uuid::Uuid::new_v4().to_string();
        let path = root()?.join(&id);
        fs::create_dir(&path)?;
        let v = json!({"id":id,"name":name,"device":id,"started":now()});
        ipc::save(&path.join("session.json"), &v)?;
        self.current = Some(v);
        Ok(())
    }
    pub fn end(&mut self) -> Result<()> {
        if let Some(mut v) = self.current.take() {
            v["ended"] = json!(now());
            ipc::save(&dir(string(&v["id"]))?.join("session.json"), &v)?
        }
        Ok(())
    }
    pub fn log(&self, op: &str, ok: bool, marker: V) -> Result<()> {
        if let Some(v) = &self.current {
            let path = dir(string(&v["id"]))?.join("activity.jsonl");
            let mut opts = fs::OpenOptions::new();
            opts.create(true).append(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                opts.mode(0o600).custom_flags(libc::O_NOFOLLOW);
            }
            if path.try_exists()? {
                ensure!(path.symlink_metadata()?.is_file())
            }
            writeln!(
                opts.open(path)?,
                "{}",
                json!({"at":now(),"marker":marker,"text":format!("{}{}",if ok{""}else{"Failed · "},op)})
            )?
        }
        Ok(())
    }
    pub fn revoke(&mut self) {
        self.share = None
    }
    pub fn agent(&self, offset: u64) -> Result<V> {
        let (id, until) = self
            .share
            .as_ref()
            .context("Choose a past session in History and enable Share with agent")?;
        ensure!(now() < *until, "History approval expired");
        self.read(id, offset)
    }
    fn read(&self, id: &str, offset: u64) -> Result<V> {
        let s = header(id)?;
        let path = dir(id)?;
        let f = path.join("activity.jsonl");
        let mut entries = vec![];
        if f.try_exists()? {
            ensure!(f.symlink_metadata()?.is_file() && f.metadata()?.len() <= 16 * 1024 * 1024);
            entries = fs::read_to_string(f)?
                .lines()
                .filter_map(|line| serde_json::from_str::<V>(line).ok())
                .collect()
        }
        let mut media = vec![];
        for f in fs::read_dir(&path)?.flatten() {
            let name = f.file_name().to_string_lossy().into_owned();
            if f.file_type()?.is_file()
                && name
                    .strip_prefix("Pairkite-")
                    .and_then(|s| {
                        s.strip_suffix(".jpg")
                            .or_else(|| s.strip_suffix(".webm").or_else(|| s.strip_suffix(".mp4")))
                    })
                    .is_some_and(|s| uuid::Uuid::parse_str(s).is_ok())
            {
                media.push(json!({"name":name,"at":f.metadata()?.modified()?.duration_since(std::time::UNIX_EPOCH)?.as_millis(),"path":f.path()}))
            }
        }
        // Only finalized movies in this session may back a seek link.
        let videos: HashMap<_, _> = media
            .iter()
            .filter_map(|m| {
                let file = string(&m["name"]);
                Some((
                    file.strip_suffix(".mp4")
                        .or_else(|| file.strip_suffix(".webm"))?,
                    file,
                ))
            })
            .collect();
        for row in entries.iter_mut().filter_map(V::as_object_mut) {
            row.remove("playback");
            if let Some(marker) = row.remove("marker")
                && let Some(file) = videos.get(string(&marker["base"]))
                && let Some(ms) = marker["offsetMs"].as_u64().filter(|n| *n <= 3_610_000)
            {
                row.insert("playback".into(), json!({"file":file,"offsetMs":ms}));
            }
        }
        for rows in [&mut entries, &mut media] {
            rows.sort_by_key(|r| r["at"].as_u64())
        }
        let shared = self
            .share
            .as_ref()
            .filter(|(k, t)| k == id && *t > now())
            .map_or(0, |s| s.1);
        let next = offset.saturating_add(100);
        let more = next < entries.len().max(media.len()) as u64;
        let page = |rows: Vec<V>| {
            rows.into_iter()
                .skip(offset as usize)
                .take(100)
                .collect::<Vec<_>>()
        };
        Ok(
            json!({"session":s,"entries":page(entries),"media":page(media),"next":more.then_some(next),"sharedUntil":shared}),
        )
    }
    pub fn handle(&mut self, ch: &str, a: &V) -> Result<V> {
        let current = self.current.as_ref().map(|v| string(&v["id"]));
        if ch == "history:list" {
            let mut rows = vec![];
            for entry in fs::read_dir(root()?)?.flatten() {
                let id = entry.file_name().to_string_lossy().into_owned();
                if Some(id.as_str()) != current
                    && let Ok(v) = header(&id)
                {
                    rows.push(v)
                }
            }
            rows.sort_by_key(|r| std::cmp::Reverse(r["started"].as_u64()));
            return Ok(json!(rows));
        }
        let id = string(&a[0]);
        ensure!(Some(id) != current, "Finish the session first");
        header(id)?;
        match ch {
            "history:allow" => {
                self.share = (a[1] == true).then(|| (id.into(), now() + 1800000));
                self.read(id, 0)
            }
            "history:read" => self.read(id, a[1].as_u64().unwrap_or(0)),
            "history:clear" => {
                self.share = None;
                let trash = root()?.join(format!("deleting-{id}"));
                fs::rename(dir(id)?, &trash)?;
                fs::remove_dir_all(trash)?;
                Ok(V::Null)
            }
            "history:open" | "history:reveal" | "history:play" => {
                let name = string(&a[1]);
                let ext = if name.ends_with(".jpg") {
                    ".jpg"
                } else if name.ends_with(".mp4") {
                    ".mp4"
                } else {
                    ".webm"
                };
                let media = name
                    .strip_prefix("Pairkite-")
                    .and_then(|v| v.strip_suffix(ext))
                    .context("Invalid media")?;
                ensure!(uuid::Uuid::parse_str(media)?.to_string() == media);
                let path = dir(id)?.join(name);
                ensure!(path.symlink_metadata()?.is_file());
                if ch == "history:play" {
                    use base64::{Engine, engine::general_purpose::STANDARD};
                    use std::io::{Read, Seek, SeekFrom};
                    let mut file = fs::File::open(path)?;
                    let offset = a[2].as_u64().context("Missing offset")?;
                    ensure!(
                        matches!(ext, ".webm" | ".mp4")
                            && file.metadata()?.len() <= 512 * 1024 * 1024
                            && offset <= file.metadata()?.len()
                    );
                    file.seek(SeekFrom::Start(offset))?;
                    let mut data = vec![];
                    file.take(512 * 1024).read_to_end(&mut data)?;
                    return Ok(json!(STANDARD.encode(data)));
                }
                #[cfg(unix)]
                {
                    let mut cmd = std::process::Command::new("/usr/bin/open");
                    if ch == "history:reveal" {
                        cmd.arg("-R");
                    }
                    cmd.arg(path).spawn()?;
                }
                #[cfg(windows)]
                {
                    let mut cmd = std::process::Command::new("explorer.exe");
                    if ch == "history:reveal" {
                        cmd.arg("/select,");
                    }
                    cmd.arg(path).spawn()?;
                }
                Ok(json!(""))
            }
            _ => bail!("Unknown history action"),
        }
    }
}
