use crate::*;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use hmac::{Hmac, Mac};
use sha2::Sha256;
use subtle::ConstantTimeEq;

pub fn mac(key: &[u8], data: &str) -> [u8; 32] {
    let mut h = Hmac::<Sha256>::new_from_slice(key).unwrap();
    h.update(data.as_bytes());
    h.finalize().into_bytes().into()
}
pub struct Invite {
    key: [u8; 32],
    pub peer: String,
    pub expires: u64,
    failures: u8,
    verified: Option<String>,
}
impl Invite {
    pub fn generate() -> (Self, String) {
        let root = rand::random::<[u8; 16]>();
        let code = format!("WH2-{}", URL_SAFE_NO_PAD.encode(root));
        (Self::derive(&root, "WH2"), code)
    }
    pub fn derive(root: &[u8], domain: &str) -> Self {
        let base = format!("WindowHarbor/{domain}");
        let peer = format!(
            "td{}",
            hex::encode(&mac(root, &format!("{base}/peer-id"))[..16])
        );
        Self::new(peer, mac(root, &format!("{base}/secret")))
    }
    fn new(peer: String, key: [u8; 32]) -> Self {
        Self {
            peer,
            key,
            expires: now() + 900000,
            failures: 0,
            verified: None,
        }
    }
    pub fn parse(input: &str) -> Result<Self> {
        let s: String = input.split_whitespace().collect();
        if let Some((prefix, body)) = s.split_once('-') {
            if prefix.eq_ignore_ascii_case("wh2") && body.len() == 22 {
                let bytes = URL_SAFE_NO_PAD.decode(body)?;
                ensure!(bytes.len() == 16);
                return Ok(Self::derive(&bytes, "WH2"));
            }
            if prefix.eq_ignore_ascii_case("wh1") {
                let (id, secret) = body.split_once('-').context("Invalid invite")?;
                ensure!(hex::decode(id)?.len() == 16);
                return Ok(Self::new(
                    format!("td{}", id.to_ascii_lowercase()),
                    hex::decode(secret)?
                        .try_into()
                        .ok()
                        .context("Invalid key")?,
                ));
            }
        }
        bail!("Invalid invite")
    }
    pub fn sign(&self, label: &str, t: &str) -> Result<[u8; 32]> {
        ensure!(
            self.live() && !t.is_empty() && t.len() <= 4096,
            "Invalid or expired invite"
        );
        Ok(mac(&self.key, &format!("{label}\n{t}")))
    }
    pub fn live(&self) -> bool {
        self.expires > now() && self.failures < 5
    }
    pub fn proof(&self, role: &str, t: &str) -> Result<String> {
        Ok(hex::encode(self.sign(&format!("proof:{role}"), t)?))
    }
    pub fn code(&self, t: &str) -> Result<String> {
        let n = u32::from_be_bytes(self.sign("sas", t)?[..4].try_into().unwrap()) % 1000000;
        Ok(format!("{:03} {:03}", n / 1000, n % 1000))
    }
    pub fn verify(&mut self, role: &str, t: &str, proof: &str) -> bool {
        self.verified = None;
        if self
            .proof(role, t)
            .is_ok_and(|v| bool::from(v.as_bytes().ct_eq(proof.as_bytes())))
        {
            self.verified = Some(t.into());
            true
        } else {
            self.failures = self.failures.saturating_add(1);
            false
        }
    }
    #[cfg(target_os = "macos")]
    pub fn checked(&self) -> bool {
        self.live() && self.verified.is_some()
    }
    pub fn approve(self, t: &str) -> Result<String> {
        ensure!(self.verified.as_deref() == Some(t), "Unverified helper");
        self.proof("host", t)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn electron_contract() -> Result<()> {
        let contract: V = serde_json::from_str(include_str!("../contract.json"))?;
        let transcript = string(&contract["transcript"]);
        for vector in contract["vectors"].as_array().unwrap() {
            let input = string(&vector["input"]);
            let mut key = if input.starts_with("WH") {
                Invite::parse(input)?
            } else {
                Invite::derive(&hex::decode(input)?, "pair")
            };
            assert_eq!(vector["peer"], key.peer);
            assert_eq!(vector["code"], key.code(transcript)?);
            assert_eq!(
                vector["seed"],
                hex::encode(key.sign("Zoop/QUIC/1", string(&contract["nonce"]))?)
            );
            assert_eq!(vector["helper"], key.proof("helper", transcript)?);
            assert!(key.verify("helper", transcript, string(&vector["helper"])));
            assert_eq!(vector["host"], key.approve(transcript)?);
        }
        Ok(())
    }
    #[test]
    fn vectors() {
        let (mut a, code) = Invite::generate();
        let b = Invite::parse(&code).unwrap();
        assert_eq!(a.peer, b.peer);
        assert!(a.verify("helper", "fresh", &b.proof("helper", "fresh").unwrap()));
        assert!(a.approve("replay").is_err());
        let mut c = Invite::parse("WH2-AAECAwQFBgcICQoLDA0ODw").unwrap();

        for _ in 0..5 {
            assert!(!c.verify("helper", "fake", "bad"))
        }
        assert!(!c.live());
        assert!(Invite::parse("WH2-AAECAwQFBgcICQoLDA0ODx").is_err())
    }
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires Node, esbuild and the Electron baseline Git objects"]
async fn mixed_peer() -> Result<()> {
    use std::process::Stdio;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines};
    use tokio::process::{ChildStdin, ChildStdout, Command};
    struct Peer(ChildStdin, Lines<BufReader<ChildStdout>>);
    impl Peer {
        async fn read(&mut self) -> Result<V> {
            let line = tokio::time::timeout(Duration::from_secs(10), self.1.next_line())
                .await??
                .context("peer closed")?;
            Ok(serde_json::from_str(&line)?)
        }
        async fn send(&mut self, m: V) -> Result<V> {
            self.0.write_all(format!("{m}\n").as_bytes()).await?;
            self.read().await
        }
    }
    let home = tempfile::tempdir()?;
    let dir = home.path();
    let mut child = Command::new("node")
        .arg("qa-peer.mjs")
        .arg(dir)
        .env("HOME", dir)
        .env("CFFIXED_USER_HOME", dir)
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    let mut js = Peer(
        child.stdin.take().unwrap(),
        BufReader::new(child.stdout.take().unwrap()).lines(),
    );
    let invite = js.read().await?;
    let secret = rand::random::<[u8; 32]>();
    for paired in [false, true] {
        let pair = paired.then(|| hex::encode(secret));
        let t = format!(
            "WindowHarbor/v1|host={}|helper={}",
            hex::encode(rand::random::<[u8; 32]>()),
            hex::encode(rand::random::<[u8; 32]>())
        );
        let mut helper = if paired {
            Invite::derive(&secret, "pair")
        } else {
            Invite::parse(string(&invite["invite"]))?
        };
        let answer = js
            .send(json!({"action":"host","pair":pair,"t":t,"proof":helper.proof("helper",&t)?}))
            .await?;
        assert_eq!(helper.peer, answer["peer"]);
        assert_eq!(helper.code(&t)?, answer["code"]);
        assert!(helper.verify("host", &t, string(&answer["proof"])));
        let (mut host, code) = Invite::generate();
        if paired {
            host = Invite::derive(&secret, "pair")
        }
        let answer = js
            .send(json!({"action":"helper","pair":pair,"t":t,"invite":code}))
            .await?;
        assert_eq!(host.peer, answer["peer"]);
        assert_eq!(host.code(&t)?, answer["code"]);
        assert!(!host.verify("helper", "old", string(&answer["proof"])));
        assert!(host.verify("helper", &t, string(&answer["proof"])));
        assert_eq!(
            js.send(json!({"action":"confirm","proof":host.approve(&t)?,"t":t}))
                .await?,
            true
        );
    }
    let read = || zoop_client::call(dir, json!({"kind":"engine","request":{"op":"windows"}}));
    let click = || {
        zoop_client::call(
            dir,
            json!({"kind":"engine","request":{"op":"click","ref":"@abc:e1"}}),
        )
    };
    for (action, allowed) in [
        ("start", true),
        ("cancel", false),
        ("return", true),
        ("pause", false),
        ("resume", true),
        ("revoke", true),
        ("end", false),
    ] {
        let reply = js.send(json!({"action":action})).await?;
        assert_eq!(reply["hits"], u32::from(action != "start"));
        assert_eq!(read().await.is_ok(), allowed, "{action}");
        if action == "start" {
            assert_eq!(click().await?["hits"], 1)
        }
        if !allowed || action == "revoke" {
            assert!(click().await.is_err())
        }
    }
    drop(js);
    ensure!(
        tokio::time::timeout(Duration::from_secs(5), child.wait())
            .await??
            .success()
    );
    ensure!(!dir.join("agent-endpoint.json").exists());
    Ok(())
}
