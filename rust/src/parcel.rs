use anyhow::{Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{io::Write, path::Path};
use tempfile::NamedTempFile;
pub struct Part {
    updated: std::time::Instant,
    id: String,
    size: u64,
    offset: u64,
    digest: String,
    file: NamedTempFile,
    hash: Sha256,
}
impl Part {
    pub fn expired(&self) -> bool {
        self.updated.elapsed().as_secs() >= 95
    }
}
pub fn write(state: &mut Option<Part>, m: &Value, dir: &Path) -> Result<String> {
    let id = m["id"].as_str().unwrap_or_default();
    ensure!(uuid::Uuid::parse_str(id).is_ok());
    if m["cancel"] == true {
        if state.as_ref().is_some_and(|p| p.id == id) {
            *state = None;
        }
        return Ok(String::new());
    }
    let mut old = state.take();
    let size = m["size"].as_u64().unwrap_or_default();
    let digest = m["digest"].as_str().unwrap_or_default();
    let data = m["data"].as_str().unwrap_or_default();
    ensure!((1..=268435456).contains(&size) && digest.len() == 44 && data.len() <= 262144);
    let mut p = if m["offset"] == 0 {
        Part {
            updated: std::time::Instant::now(),
            id: id.into(),
            size,
            offset: 0,
            digest: digest.into(),
            file: tempfile::Builder::new()
                .prefix(".zoop-")
                .suffix(".part")
                .tempfile_in(dir)?,
            hash: Sha256::new(),
        }
    } else {
        old.take()
            .ok_or_else(|| anyhow::anyhow!("Transfer expired"))?
    };
    ensure!(p.id == id && p.size == size && p.digest == digest && m["offset"] == p.offset);
    let bytes = STANDARD.decode(data)?;
    ensure!(bytes.len() as u64 == (size - p.offset).min(196608));
    ensure!(!p.expired());
    p.updated = std::time::Instant::now();
    p.file.write_all(&bytes)?;
    p.hash.update(&bytes);
    p.offset += bytes.len() as u64;
    if p.offset < size {
        *state = Some(p);
        return Ok(String::new());
    }
    ensure!(
        STANDARD.encode(p.hash.finalize()) == p.digest,
        "Transfer checksum mismatch"
    );
    let name = format!("Zoop-{}.bin", uuid::Uuid::new_v4());
    p.file.persist_noclobber(dir.join(&name))?;
    Ok(name)
}
#[test]
fn streamed_file() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let mut state = None;
    let data = vec![17u8; 5_000_001];
    let digest = STANDARD.encode(Sha256::digest(&data));
    let id = uuid::Uuid::new_v4().to_string();
    let mut name = String::new();
    for (idx, b) in data.chunks(196608).enumerate() {
        name = write(
            &mut state,
            &serde_json::json!({"id":id,"data":STANDARD.encode(b),"offset":idx*196608,"size":data.len(),"digest":digest}),
            dir.path(),
        )?;
    }
    assert_eq!(std::fs::read(dir.path().join(name))?, data);
    assert!(state.is_none());
    Ok(())
}
