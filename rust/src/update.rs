use crate::*;
use base64::{Engine, engine::general_purpose::STANDARD};
use ed25519_dalek::{Signature, VerifyingKey};
use sha2::{Digest, Sha256};
pub fn verify(a: &[String]) -> Result<()> {
    ensure!(a.len() == 3, "verify-package MANIFEST VERSION ARCHIVE");
    let key: V = serde_json::from_str(include_str!("../../src/main/updatePublicKey.json"))?;
    let der = STANDARD.decode(string(&key["pem"]).lines().nth(1).context("Bad key")?)?;
    let key = VerifyingKey::from_bytes(der[12..].try_into()?)?;
    let file = Path::new(&a[0]);
    ensure!(file.metadata()?.len() <= 16384);
    let signed: V = serde_json::from_slice(&fs::read(file)?)?;
    let payload = string(&signed["payload"]);
    key.verify_strict(
        payload.as_bytes(),
        &Signature::from_slice(&STANDARD.decode(string(&signed["signature"]))?)?,
    )?;
    let data: V = serde_json::from_str(payload)?;
    let version = &a[1];
    let v = semver::Version::parse(version)?;
    ensure!(
        v.pre.is_empty()
            && v.build.is_empty()
            && data["product"] == "app.windowharbor.desktop"
            && data["version"] == *version
    );
    let archive = Path::new(&a[2]);
    let name = archive
        .file_name()
        .and_then(|s| s.to_str())
        .context("Bad path")?;
    ensure!(
        name == format!("Pairkite-{version}-arm64-mac.zip")
            || name == format!("Pairkite-Setup-{version}-x64.exe")
    );
    let entry = &data["files"][name];
    let size = entry["size"].as_u64().context("Missing file")?;
    let min = if name.ends_with(".exe") && entry["format"] == "zoop-nsis-x64-v1" {
        5_000_000
    } else {
        10_000_000
    };
    ensure!((min..=300_000_000).contains(&size) && archive.metadata()?.len() == size);
    let mut hash = Sha256::new();
    ensure!(std::io::copy(&mut fs::File::open(archive)?, &mut hash)? == size);
    ensure!(
        hex::encode(hash.finalize()) == entry["sha256"],
        "Package checksum mismatch"
    );
    println!("Verified {name}");
    Ok(())
}
