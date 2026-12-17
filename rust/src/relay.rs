use crate::*;
use iroh::{Endpoint, SecretKey, endpoint::presets};
use tokio::sync::mpsc;
const ALPN: &[u8] = b"pairkite/preview/1";
pub struct Dial {
    pub id: String,
    pub send: mpsc::Sender<String>,
    task: tokio::task::JoinHandle<()>,
}
impl Drop for Dial {
    fn drop(&mut self) {
        self.task.abort()
    }
}
impl Dial {
    pub fn start(app: App, id: String, seed: [u8; 32], host: bool) -> Self {
        let (send, rx) = mpsc::channel(640);
        let key = id.clone();
        let task = tokio::spawn(async move {
            let _ = run(&app, &key, seed, host, rx).await;
            emit(&app, "internet:event", json!({"id":key,"closed":true}))
        });
        Self { id, send, task }
    }
}
async fn run(
    app: &App,
    id: &str,
    seed: [u8; 32],
    host: bool,
    mut rx: mpsc::Receiver<String>,
) -> Result<()> {
    let key = |h| {
        SecretKey::from_bytes(&auth::mac(
            &seed,
            if h {
                "endpoint/host"
            } else {
                "endpoint/helper"
            },
        ))
    };
    let expected = key(!host).public();
    let ep = Endpoint::builder(presets::N0)
        .secret_key(key(host))
        .alpns(vec![ALPN.to_vec()])
        .bind()
        .await?;
    ep.online().await;
    let conn = if host {
        ep.accept().await.context("Closed")?.await?
    } else {
        ep.connect(expected, ALPN).await?
    };
    ensure!(conn.remote_id() == expected && conn.alpn() == ALPN);
    let (mut send, mut recv) = if host {
        conn.accept_bi().await?
    } else {
        conn.open_bi().await?
    };
    let nonce = rand::random::<[u8; 32]>();
    let mut other = [0; 32];
    send.write_all(&nonce).await?;
    recv.read_exact(&mut other).await?;
    let (a, b, c, d) = if host {
        (ep.id(), expected, nonce, other)
    } else {
        (expected, ep.id(), other, nonce)
    };
    let transcript = format!("Zoop/QUIC/1|{a}|{b}|{}|{}", hex::encode(c), hex::encode(d));
    emit(
        app,
        "internet:event",
        json!({"id":id,"transcript":transcript,"route":"iroh"}),
    );
    let read = async {
        loop {
            let mut size = [0; 2];
            recv.read_exact(&mut size).await?;
            let n = u16::from_be_bytes(size) as usize;
            ensure!((1..=61000).contains(&n));
            let mut buf = vec![0; n];
            recv.read_exact(&mut buf).await?;
            emit(
                app,
                "internet:event",
                json!({"id":id,"data":String::from_utf8(buf)?}),
            )
        }
    };
    let write = async {
        while let Some(data) = rx.recv().await {
            ensure!((1..=61000).contains(&data.len()));
            send.write_all(&(data.len() as u16).to_be_bytes()).await?;
            send.write_all(data.as_bytes()).await?
        }
        Ok(())
    };
    tokio::select! {r=read=>r,w=write=>w}
}

#[tokio::test]
async fn pinned_loopback_disconnect() -> Result<()> {
    async fn make(seed: [u8; 32], role: &str) -> Result<Endpoint> {
        Ok(Endpoint::builder(presets::Minimal)
            .clear_ip_transports()
            .clear_relay_transports()
            .clear_address_lookup()
            .bind_addr("127.0.0.1:0")?
            .secret_key(SecretKey::from_bytes(&auth::mac(
                &seed,
                &format!("endpoint/{role}"),
            )))
            .alpns(vec![ALPN.to_vec()])
            .bind()
            .await?)
    }
    let seed = rand::random();
    let mut previous = None;
    for round in 0..2 {
        let host = make(seed, "host").await?;
        if let Some((identity, addr)) = previous {
            ensure!(identity == host.id() && addr != host.addr());
        }
        previous = Some((host.id(), host.addr()));
        let helper = make(seed, "helper").await?;
        // The same two-byte transport envelope carries commands and Watch.
        let request = format!("m{}", json!({"t":"watch","id":1,"width":960}));
        let reply = format!("m{}", json!({"t":"watched","id":1,"error":"busy"}));
        let payload = if round == 0 {
            b"\0\x03one"
        } else {
            b"\0\x03two"
        };
        tokio::time::timeout(Duration::from_secs(8), async {
            let accepting = async {
                let c = host.accept().await.context("no host")?.await?;
                ensure!(c.remote_id() == helper.id());
                let (mut tx, mut rx) = c.accept_bi().await?;
                let mut data = [0; 5];
                rx.read_exact(&mut data).await?;
                ensure!(&data == payload);
                tx.write_all(b"\0\x03ack").await?;
                let mut size = [0; 2];
                rx.read_exact(&mut size).await?;
                ensure!(u16::from_be_bytes(size) as usize == request.len());
                let mut watch = vec![0; request.len()];
                rx.read_exact(&mut watch).await?;
                ensure!(watch == request.as_bytes());
                tx.write_all(&(reply.len() as u16).to_be_bytes()).await?;
                tx.write_all(reply.as_bytes()).await?;
                let mut next = [0; 1];
                ensure!(rx.read_exact(&mut next).await.is_err());
                Ok::<_, anyhow::Error>(())
            };
            let dialing = async {
                let c = helper.connect(host.addr(), ALPN).await?;
                ensure!(c.remote_id() == host.id());
                let (mut tx, mut rx) = c.open_bi().await?;
                tx.write_all(payload).await?;
                let mut data = [0; 5];
                rx.read_exact(&mut data).await?;
                ensure!(&data == b"\0\x03ack");
                tx.write_all(&(request.len() as u16).to_be_bytes()).await?;
                tx.write_all(request.as_bytes()).await?;
                let mut size = [0; 2];
                rx.read_exact(&mut size).await?;
                ensure!(u16::from_be_bytes(size) as usize == reply.len());
                let mut watch = vec![0; reply.len()];
                rx.read_exact(&mut watch).await?;
                ensure!(watch == reply.as_bytes());
                c.close(0u32.into(), b"outage");
                Ok::<_, anyhow::Error>(())
            };
            tokio::try_join!(accepting, dialing)
        })
        .await??;
        host.close().await;
        helper.close().await;
    }
    Ok(())
}
