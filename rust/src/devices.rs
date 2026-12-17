use crate::*;
use chacha20poly1305::{KeyInit, XChaCha20Poly1305, aead::Aead};
use sha2::{Digest, Sha256};

#[derive(Default)]
pub struct Devices(Option<Vec<V>>);
fn file() -> Result<PathBuf> {
    Ok(profile()?.join("zoop-devices.enc"))
}
fn cipher(create: bool) -> Result<XChaCha20Poly1305> {
    let account = hex::encode(Sha256::digest(
        profile()?.canonicalize()?.as_os_str().as_encoded_bytes(),
    ));
    let entry = keyring::Entry::new("com.pairkite.zoop.lab.devices", &account)?;
    let secret = match entry.get_secret() {
        Ok(k) => k,
        Err(keyring::Error::NoEntry) if create => {
            let k = rand::random::<[u8; 32]>();
            entry.set_secret(&k)?;
            k.to_vec()
        }
        _ => bail!("Secure storage unavailable"),
    };
    XChaCha20Poly1305::new_from_slice(&secret).map_err(|_| anyhow!("Invalid key"))
}
fn decrypt(c: &XChaCha20Poly1305, data: &[u8]) -> Result<Vec<V>> {
    ensure!(data.len() >= 40);
    let clear = c
        .decrypt((&data[..24]).into(), &data[24..])
        .map_err(|_| anyhow!("Unable to decrypt pairing records"))?;
    Ok(serde_json::from_slice(&clear)?)
}
fn encrypt(c: &XChaCha20Poly1305, rows: &[V]) -> Result<Vec<u8>> {
    let nonce = rand::random::<[u8; 24]>();
    let mut encrypted = nonce.to_vec();
    encrypted.extend(
        c.encrypt((&nonce).into(), serde_json::to_vec(rows)?.as_slice())
            .map_err(|_| anyhow!("Cannot save pairing"))?,
    );
    Ok(encrypted)
}
impl Devices {
    pub fn lock(&mut self) {
        self.0 = None
    }
    pub fn home(&mut self, unlock: bool) -> Result<V> {
        let f = file()?;
        if self.0.is_none() && f.try_exists()? {
            if !unlock {
                return Ok(json!({"locked":true,"devices":[],"warning":""}));
            }
            self.0 = Some(decrypt(&cipher(false)?, &ipc::private(&f)?)?)
        }
        let devices: Vec<_> = self
            .0
            .iter()
            .flatten()
            .map(|r| json!({"id":r["id"],"role":r["role"],"name":r["name"],"lastUsed":r["lastUsed"]}))
            .collect();
        Ok(json!({"locked":false,"devices":devices,"warning":""}))
    }
    pub fn get(&self, id: &V, role: &str) -> Result<V> {
        self.0
            .iter()
            .flatten()
            .find(|r| r["id"] == *id && r["role"] == role)
            .cloned()
            .context("Unlock saved devices or use a new invite")
    }
    fn save(&mut self, mut rows: Vec<V>) -> Result<()> {
        use std::io::Write;
        let f = file()?;
        ensure!(
            self.0.is_some() || !f.try_exists()?,
            "Unlock saved devices first"
        );
        rows.sort_by_key(|r| std::cmp::Reverse(r["lastUsed"].as_u64()));
        rows.truncate(12);
        let data = encrypt(&cipher(!f.try_exists()?)?, &rows)?;
        let mut tmp = tempfile::NamedTempFile::new_in(profile()?)?;
        tmp.write_all(&data)?;
        tmp.as_file().sync_all()?;
        tmp.persist(f)?;
        self.0 = Some(rows);
        Ok(())
    }
    pub fn remember(&mut self, role: &str, name: &str, secret: &str, g: &V) -> Result<V> {
        ensure!(secret.len() == 64 && hex::decode(secret)?.len() == 32);
        let id = hex::encode(rand::random::<[u8; 16]>());
        let mut rows = self.0.clone().unwrap_or_default();
        rows.push(
            json!({"id":id,"role":role,"name":name,"secret":secret,"lastUsed":now(),"grants":g}),
        );
        self.save(rows)?;
        Ok(json!(id))
    }
    fn refreshed(&self, id: &V, role: &str, g: &V, at: u64) -> Result<Vec<V>> {
        let mut rows = self.0.clone().context("Unlock saved devices")?;
        let row = rows
            .iter_mut()
            .find(|r| r["id"] == *id && r["role"] == role)
            .context("Device forgotten")?;
        row["lastUsed"] = json!(at);
        if role == "host" {
            row["grants"] = grants(g);
        }
        Ok(rows)
    }
    pub fn refresh(&mut self, id: &V, role: &str, g: &V) -> Result<()> {
        let rows = self.refreshed(id, role, g, now())?;
        if let Err(e) = self.save(rows.clone()) {
            self.0 = Some(rows);
            return Err(e);
        }
        Ok(())
    }
    pub fn forget(&mut self, id: &V) -> Result<bool> {
        let mut rows = self.0.clone().context("Unlock first")?;
        let before = rows.len();
        rows.retain(|r| r["id"] != *id);
        if rows.len() == before {
            return Ok(false);
        }
        self.save(rows)?;
        Ok(true)
    }
}
pub fn invite(row: &V) -> Result<auth::Invite> {
    let bytes = hex::decode(string(&row["secret"]))?;
    ensure!(bytes.len() == 32);
    Ok(auth::Invite::derive(&bytes, "pair"))
}
#[test]
fn sealed() {
    let c = XChaCha20Poly1305::new(&[1; 32].into());
    let v = json!({"secret":"private example data"});
    let mut data = encrypt(&c, std::slice::from_ref(&v)).unwrap();
    assert!(!String::from_utf8_lossy(&data).contains("private"));
    assert_eq!(decrypt(&c, &data).unwrap(), vec![v]);
    data[0] ^= 1;
    assert!(decrypt(&c, &data).is_err())
}
#[test]
fn edits_replace_permissions() -> Result<()> {
    let d = Devices(Some(vec![
        json!({"id":"a","role":"host","grants":{"view":true,"interact":true,"terminal":true,"terminalSession":true}}),
    ]));
    let r = d.refreshed(&json!("a"), "host", &json!({"terminalSession":true}), 42)?;
    assert_eq!(r[0]["grants"], grants(&V::Null));
    assert_eq!(r[0]["lastUsed"], 42);
    assert!(d.refreshed(&json!("a"), "helper", &V::Null, 42).is_err());
    Ok(())
}

fn unpack(bytes: &[u8], key: &[u8]) -> Result<(Vec<V>, V)> {
    use chacha20poly1305::ChaCha20Poly1305;
    ensure!((28..=65536).contains(&bytes.len()) && key.len() == 32);
    let cipher =
        ChaCha20Poly1305::new_from_slice(key).map_err(|_| anyhow!("Invalid recovery code"))?;
    let clear = cipher
        .decrypt((&bytes[..12]).into(), &bytes[12..])
        .map_err(|_| anyhow!("Invalid recovery code or file"))?;
    let v: V = serde_json::from_slice(&clear)?;
    ensure!(v["schema"] == 1);
    let prefs = &v["settings"];
    ensure!(prefs["sounds"].is_boolean() && prefs["remember"].is_boolean());
    let mut all = vec![];
    let mut ids = std::collections::HashSet::new();
    for r in v["records"].as_array().context("Invalid migration")? {
        let id = string(&r["id"]);
        let secret = string(&r["secret"]);
        ensure!(
            all.len() < 12
                && id.len() == 32
                && hex::decode(id)?.len() == 16
                && ids.insert(id)
                && secret.len() == 64
                && hex::decode(secret)?.len() == 32
                && r["lastUsed"].is_u64()
                && matches!(string(&r["role"]), "host" | "helper")
        );
        all.push(
            json!({"id":id,"name":peer_name(string(&r["name"]),"Saved device"),"role":r["role"],
            "secret":secret,"lastUsed":r["lastUsed"],"grants":grants(&V::Null)}),
        );
    }
    Ok((
        all,
        json!({"sounds":prefs["sounds"],"remember":prefs["remember"]}),
    ))
}
pub fn import(path: &Path) -> Result<()> {
    let dir = profile()?;
    ensure!(
        dir.symlink_metadata()?.is_dir()
            && !dir.join("Local State").exists()
            && !dir.join("agent-endpoint.json").exists()
    );
    let lock = fs::OpenOptions::new()
        .write(true)
        .truncate(false)
        .create(true)
        .open(dir.join("zoop.lock"))?;
    lock.try_lock().context("Quit Zoop before migration")?;
    let prefs = dir.join("preferences.json");
    ensure!(
        !file()?.try_exists()? && !prefs.try_exists()?,
        "Choose an unused destination"
    );
    let bytes = ipc::private(path)?;
    let key = hex::decode(rpassword::prompt_password("Private migration code: ")?.trim())?;
    let (rows, settings) = unpack(&bytes, &key)?;
    ipc::save(&prefs, &settings)?;
    if !rows.is_empty()
        && let Err(e) = Devices::default().save(rows)
    {
        fs::remove_file(prefs)?;
        return Err(e);
    }
    println!("Imported preferences and devices. No access granted.");
    Ok(())
}
#[test]
fn migration_contract() -> Result<()> {
    let bytes = hex::decode(include_str!("../migration-vector.txt").trim())?;
    assert!(unpack(&bytes, &[0; 32]).is_err());
    let (rows, prefs) = unpack(&bytes, &[3; 32])?;
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["id"], "11".repeat(16));
    assert_eq!(rows[0]["grants"], grants(&V::Null));
    assert_eq!(prefs["sounds"], false);
    Ok(())
}
