use crate::*;
use base64::{Engine, engine::general_purpose::STANDARD};
use image::{RgbImage, codecs::jpeg::JpegEncoder, imageops};
use xcap::Monitor;

#[derive(Default)]
pub struct Capture {
    pub layout: V,
    pub ready: bool,
    pub recording: bool,
    pub allowed: bool,
    pub frame: Option<(String, u64, V)>,
    pub generation: u64,
}
impl Capture {
    pub fn state(&self) -> &'static str {
        if !self.ready {
            "off"
        } else if self.recording {
            "recording"
        } else if self.allowed {
            "recording-allowed"
        } else {
            "sharing"
        }
    }
    pub fn stop(&mut self, app: &App) {
        if self.layout.is_null() {
            return;
        }
        *self = Self {
            generation: self.generation + 1,
            ..Default::default()
        };
        emit(app, "visual:ended", V::Null);
        emit(app, "host:screen", json!("off"))
    }
    pub fn handoff(&mut self, app: &App, held: bool) {
        self.generation += 1;
        self.frame = None;
        if self.ready {
            emit(app, "visual:hold", json!(held))
        } else {
            self.stop(app)
        }
    }
    pub fn authorize(&mut self, r: &V, interact: bool) -> Result<()> {
        ensure!(self.ready, "Share screens first");
        match string(&r["action"]) {
            "beginVideo" => {
                ensure!(self.allowed && !self.recording, "Allow recording first");
                self.allowed = false;
                self.recording = true
            }
            "readVideo" | "endVideo" => ensure!(self.recording, "Recording inactive"),
            "clip" => {
                ensure!(!self.recording && (1..=15).contains(&r["seconds"].as_u64().unwrap_or(5)))
            }
            "point" => ensure!(interact, "App control required"),
            "photo" | "part" => {}
            _ => bail!("Invalid capture"),
        }
        Ok(())
    }
}
fn displays() -> Result<(Vec<Monitor>, V)> {
    let monitors = Monitor::all()?;
    ensure!((1..=16).contains(&monitors.len()));
    let mut total = 0u32;
    let mut height = 0;
    let mut tiles = vec![];
    for m in &monitors {
        let (w, h) = (m.width()?, m.height()?);
        ensure!((1..=32768).contains(&w) && (1..=32768).contains(&h));
        tiles.push(json!({"id":m.id()?,"scale":m.scale_factor()?,"rotation":m.rotation()?,"bounds":{"x":m.x()?,"y":m.y()?,"width":w,"height":h}}));
        total += w;
        height = height.max(h);
    }
    let scale = (1920. / total as f64).min(1080. / height as f64).min(1.);
    let scaled = |n: u64| (n as f64 * scale).round() as u32;
    let mut x = 0;
    for t in &mut tiles {
        let left = scaled(x);
        t["x"] = json!(left);
        x += t["bounds"]["width"].as_u64().unwrap();
        t["width"] = json!(scaled(x) - left);
        t["height"] = json!(scaled(t["bounds"]["height"].as_u64().unwrap()))
    }
    Ok((
        monitors,
        json!({"tiles":tiles,"width":scaled(x),"height":scaled(height as u64)}),
    ))
}
pub fn arm() -> Result<V> {
    Ok(displays()?.1)
}
pub async fn pixels(app: &App) -> Result<V> {
    let state = app.state::<State>();
    let (layout, generation, epoch) = {
        let c = state.lock().unwrap();
        c.s.authorize(c.s.role, "windows")?;
        ensure!(!c.capture.layout.is_null() && matches!(c.s.role, Role::Local | Role::Host));
        (c.capture.layout.clone(), c.capture.generation, c.epoch)
    };
    let app2 = app.clone();
    let bytes = tokio::task::spawn_blocking(move || -> Result<Vec<u8>> {
        let (ms, actual) = displays()?;
        ensure!(actual == layout, "Displays changed");
        let mut img = RgbImage::new(
            layout["width"].as_u64().unwrap() as u32,
            layout["height"].as_u64().unwrap() as u32,
        );
        for (m, t) in ms.iter().zip(layout["tiles"].as_array().unwrap()) {
            {
                let s = app2.state::<State>();
                let c = s.lock().unwrap();
                ensure!(system::safe() && c.epoch == epoch && c.capture.generation == generation)
            }
            let src = m.capture_image()?;
            let tile = imageops::resize(
                &src,
                t["width"].as_u64().unwrap() as u32,
                t["height"].as_u64().unwrap() as u32,
                imageops::FilterType::Nearest,
            );
            imageops::replace(
                &mut img,
                &image::DynamicImage::ImageRgba8(tile).into_rgb8(),
                t["x"].as_i64().unwrap(),
                0,
            );
        }
        ensure!(arm()? == layout);
        let mut data = vec![];
        JpegEncoder::new_with_quality(&mut data, 86).encode_image(&img)?;
        Ok(data)
    })
    .await??;
    let c = state.lock().unwrap();
    ensure!(system::safe() && c.epoch == epoch && generation == c.capture.generation);
    Ok(json!(STANDARD.encode(bytes)))
}
pub async fn host(app: &App, r: &V, epoch: u64, engine: &engine::Engine) -> Result<V> {
    let state = app.state::<State>();
    let action = string(&r["action"]);
    let _input = if matches!(action, "point" | "photo") {
        Some(engine.input.lock().await)
    } else {
        None
    };
    let win = if matches!(action, "point" | "photo") {
        let list = engine.run(&json!({"op":"windows"})).await?;
        list["windows"]
            .as_array()
            .unwrap()
            .iter()
            .find(|w| w["focused"] == true)
            .cloned()
            .unwrap_or_default()
    } else {
        V::Null
    };
    let (pending, generation, layout, interact) = {
        let mut c = state.lock().unwrap();
        ensure!(c.epoch == epoch);
        let interact = c.s.grants["interact"] == true;
        c.capture.authorize(r, interact)?;
        if action == "point" {
            let (id, at, old) = c.capture.frame.take().context("Fresh photo required")?;
            ensure!(
                !win.is_null()
                    && win == old
                    && now().saturating_sub(at) < 30000
                    && r["frame"] == id,
                "Foreground changed"
            )
        }
        if action == "photo" {
            c.capture.frame = None
        }
        let pending = c.ask(app, "capture", json!({"request":r}))?;
        (
            pending,
            c.capture.generation,
            c.capture.layout.clone(),
            interact,
        )
    };
    let reply = wait(app, pending, 22).await;
    {
        let mut c = state.lock().unwrap();
        ensure!(
            c.epoch == epoch && generation == c.capture.generation && system::safe(),
            "Sharing changed"
        );
        if action == "beginVideo" || action == "readVideo" {
            if reply.is_err() || reply.as_ref().is_ok_and(|v| v["done"] == true) {
                c.capture.recording = false
            }
            c.sync_screen(app)?;
        }
    }
    let mut v = reply?;
    if action == "photo" {
        let mut c = state.lock().unwrap();
        ensure!(c.epoch == epoch && c.capture.generation == generation);
        ensure!(v["width"] == layout["width"] && v["height"] == layout["height"]);
        v["clickable"] = json!(interact && !win.is_null());
        v["windowId"] = win["windowId"].clone();
        c.capture.frame = Some((string(&v["frame"]).into(), now(), win.clone()))
    }
    if action == "point" {
        ensure!(v["match"] == true, "Point not verified");
        let x = r["x"].as_i64().context("x")?;
        let y = r["y"].as_i64().context("y")?;
        let t = layout["tiles"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| {
                let left = t["x"].as_i64().unwrap();
                (left..left + t["width"].as_i64().unwrap()).contains(&x)
                    && (0..t["height"].as_i64().unwrap()).contains(&y)
            })
            .context("Point outside display")?;
        let pos = |axis: &str, dim: &str, n: i64| {
            t["bounds"][axis].as_i64().unwrap()
                + (2 * n + 1) * t["bounds"][dim].as_i64().unwrap() / (2 * t[dim].as_i64().unwrap())
        };
        let id = string(&win["windowId"])
            .strip_prefix("w-")
            .context("Invalid window")?
            .parse::<u64>()?;
        let text = string(&r["text"]);
        ensure!(
            text.encode_utf16().count() <= 256
                && !regex::Regex::new(r"[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]")?.is_match(text)
        );
        let mut cmd = tokio::process::Command::new(std::env::current_exe()?.with_file_name(
            if cfg!(windows) {
                "PairkitePoint.exe"
            } else {
                "PairkitePoint"
            },
        ));
        cmd.args([
            id.to_string(),
            win["pid"].to_string(),
            pos("x", "width", x - t["x"].as_i64().unwrap()).to_string(),
            pos("y", "height", y).to_string(),
        ]);
        if !text.is_empty() {
            cmd.arg("1");
        }
        let result = engine.process(cmd, text, true).await?;
        ensure!(
            result["exitCode"] == 0,
            "Input unconfirmed. Inspect before continuing."
        );
        return Ok(json!({"ok":true,"typed":!text.is_empty()}));
    }
    Ok(v)
}
#[test]
fn permissions() {
    let mut c = Capture::default();
    assert!(c.authorize(&json!({"action":"photo"}), true).is_err());
    c.ready = true;
    assert!(c.authorize(&json!({"action":"point"}), false).is_err());
    let start = json!({"action":"beginVideo"});
    assert!(c.authorize(&start, true).is_err());
    c.allowed = true;
    assert!(c.authorize(&start, true).is_ok());
    assert!(c.authorize(&start, true).is_err())
}
