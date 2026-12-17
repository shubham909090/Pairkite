// Computer playback only. No input-device fallback, no samples on disk.
// Run device setup and teardown off the session mutex (OS privacy prompts).
use crate::*;
use base64::{Engine, engine::general_purpose::STANDARD};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use std::collections::VecDeque;

#[derive(Default)]
struct Buffer {
    rate: u32,
    failed: bool,
    samples: VecDeque<i16>,
}
impl Buffer {
    fn add(&mut self, data: &[f32], channels: usize) {
        let limit = self.rate as usize / 5;
        for frame in data.chunks_exact(channels) {
            if self.samples.len() >= limit {
                self.samples.pop_front();
            }
            let mono = frame.iter().sum::<f32>() / channels as f32;
            self.samples
                .push_back((mono.clamp(-1., 1.) * 32767.) as i16);
        }
    }
    fn read(&mut self) -> Result<V> {
        ensure!(!self.failed, "Computer audio unavailable");
        let bytes: Vec<_> = self.samples.drain(..).flat_map(i16::to_le_bytes).collect();
        Ok(json!({"rate":self.rate,"pcm":STANDARD.encode(bytes)}))
    }
}
fn open(buffer: Arc<Mutex<Buffer>>) -> Result<cpal::Stream> {
    let device = cpal::default_host()
        .default_output_device()
        .context("No output device")?;
    // CoreAudio can select the input side of a duplex device. Never let
    // a headset, USB interface or aggregate device substitute its mic.
    ensure!(!device.supports_input(), "Select a playback-only device");
    let config = device.default_output_config()?;
    let rate = config.sample_rate();
    let channels = config.channels() as usize;
    ensure!((8000..=96000).contains(&rate) && (1..=16).contains(&channels));
    ensure!(config.sample_format() == cpal::SampleFormat::F32);
    {
        let mut b = buffer.lock().unwrap();
        b.rate = rate;
        b.samples = VecDeque::with_capacity(rate as usize / 5);
    }
    let failure = buffer.clone();
    let stream = device.build_input_stream(
        config.into(),
        move |data: &[f32], _| {
            if let Ok(mut b) = buffer.try_lock() {
                b.add(data, channels);
            }
        },
        move |_| {
            if let Ok(mut b) = failure.lock() {
                b.failed = true;
            }
        },
        None,
    )?;
    stream.play()?;
    Ok(stream)
}
pub struct Tap {
    buffer: Arc<Mutex<Buffer>>,
    heartbeat: std::sync::mpsc::SyncSender<()>,
}
impl Tap {
    pub fn start() -> Self {
        let buffer = Arc::new(Mutex::new(Buffer::default()));
        let (heartbeat, rx) = std::sync::mpsc::sync_channel(1);
        let source = buffer.clone();
        std::thread::spawn(move || {
            let Ok(_stream) = open(source.clone()) else {
                source.lock().unwrap().failed = true;
                return;
            };
            // Dropping the sender on takeover or revoke immediately wakes us.
            while rx.recv_timeout(Duration::from_secs(2)).is_ok() {}
            source.lock().unwrap().failed = true;
        });
        Self { buffer, heartbeat }
    }
    pub fn read(&self) -> Result<V> {
        let _ = self.heartbeat.try_send(());
        self.buffer.lock().unwrap().read()
    }
}
#[test]
fn audio_queue_is_bounded_and_drains_once() -> Result<()> {
    let mut b = Buffer {
        rate: 10,
        ..Default::default()
    };
    b.add(&[1., 1., 1., -1., -1., -1.], 2);
    assert_eq!(b.samples, VecDeque::from([0, -32767]));
    assert_ne!(b.read()?["pcm"], "");
    assert_eq!(b.read()?["pcm"], "");
    b.failed = true;
    assert!(b.read().is_err());
    Ok(())
}
