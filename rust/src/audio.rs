// The host selects sources. Live and recording readers share each device but
// never share a cursor. Neither reader can drain or replay the other's audio.
use crate::*;
use base64::{Engine, engine::general_purpose::STANDARD};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use std::collections::VecDeque;
use std::time::Instant;

#[derive(Default)]
struct Reader {
    last: Option<Instant>,
    samples: VecDeque<i16>,
}
#[derive(Default)]
struct Buffer {
    rate: u32,
    failed: bool,
    readers: [Reader; 2],
}
impl Buffer {
    fn add<T: cpal::Sample>(&mut self, data: &[T], channels: usize)
    where
        f32: cpal::FromSample<T>,
    {
        let limit = self.rate as usize * 2 / 5;
        for reader in &mut self.readers {
            if reader.last.is_none() {
                continue;
            }
            for frame in data.chunks_exact(channels) {
                if reader.samples.len() >= limit {
                    reader.samples.pop_front();
                }
                let mono =
                    frame.iter().map(|s| s.to_sample::<f32>()).sum::<f32>() / channels as f32;
                reader
                    .samples
                    .push_back((mono.clamp(-1., 1.) * 32767.) as i16);
            }
        }
    }
    fn take(&mut self, live: bool, rate: u32) -> Result<Option<Vec<i16>>> {
        ensure!(!self.failed, "Selected audio device unavailable");
        let reader = &mut self.readers[live as usize];
        let now = Instant::now();
        if reader
            .last
            .replace(now)
            .is_none_or(|t| now.duration_since(t) > Duration::from_millis(600))
        {
            reader.samples.clear();
        }
        if self.rate == 0 {
            return Ok(None);
        }
        let count = reader.samples.len() * rate as usize / self.rate as usize;
        let frames = (0..count)
            .map(|i| reader.samples[i * self.rate as usize / rate as usize])
            .collect();
        reader.samples.clear();
        Ok(Some(frames))
    }
}
fn stream<T: cpal::SizedSample>(
    device: &cpal::Device,
    config: cpal::StreamConfig,
    buffer: Arc<Mutex<Buffer>>,
) -> Result<cpal::Stream>
where
    f32: cpal::FromSample<T>,
{
    let failure = buffer.clone();
    let channels = config.channels as usize;
    Ok(device.build_input_stream(
        config,
        move |data: &[T], _| {
            if let Ok(mut b) = buffer.try_lock() {
                b.add(data, channels);
            }
        },
        move |_| failure.lock().unwrap().failed = true,
        None,
    )?)
}
fn open(buffer: Arc<Mutex<Buffer>>, mic: bool) -> Result<cpal::Stream> {
    let host = cpal::default_host();
    let (device, config) = if mic {
        let d = host.default_input_device().context("No microphone")?;
        ensure!(d.supports_input());
        let c = d.default_input_config()?;
        (d, c)
    } else {
        let d = host.default_output_device().context("No output device")?;
        // CoreAudio opens the input side on duplex hardware. Never substitute a mic.
        ensure!(!d.supports_input(), "Select a playback-only device");
        let c = d.default_output_config()?;
        (d, c)
    };
    let rate = config.sample_rate();
    ensure!((8000..=96000).contains(&rate) && (1..=16).contains(&config.channels()));
    let s = match config.sample_format() {
        cpal::SampleFormat::F32 => stream::<f32>(&device, config.into(), buffer.clone())?,
        cpal::SampleFormat::I16 => stream::<i16>(&device, config.into(), buffer.clone())?,
        cpal::SampleFormat::I32 => stream::<i32>(&device, config.into(), buffer.clone())?,
        _ => bail!("Unsupported audio device"),
    };
    buffer.lock().unwrap().rate = rate;
    s.play()?;
    Ok(s)
}
struct Tap {
    buffer: Arc<Mutex<Buffer>>,
    heartbeat: std::sync::mpsc::SyncSender<()>,
}
impl Tap {
    fn start(mic: bool) -> Self {
        let buffer = Arc::new(Mutex::new(Buffer::default()));
        let (heartbeat, rx) = std::sync::mpsc::sync_channel(1);
        let source = buffer.clone();
        std::thread::spawn(move || {
            let Ok(_stream) = open(source.clone(), mic) else {
                source.lock().unwrap().failed = true;
                return;
            };
            while rx.recv_timeout(Duration::from_millis(900)).is_ok() {}
            source.lock().unwrap().failed = true;
        });
        Self { buffer, heartbeat }
    }
}
#[derive(Default)]
pub struct Audio {
    devices: [Option<Tap>; 2],
    pub sources: [bool; 2],
}
impl Audio {
    pub fn stop(&mut self) {
        self.devices = [None, None];
    }
    pub fn release(&mut self, live: bool) {
        for tap in &mut self.devices {
            if let Some(t) = tap {
                let mut b = t.buffer.lock().unwrap();
                b.readers[live as usize] = Reader::default();
                if b.readers.iter().all(|r| r.last.is_none()) {
                    drop(b);
                    *tap = None;
                }
            }
        }
    }
    pub fn read(&mut self, live: bool) -> Result<V> {
        let rate = if live { 24000 } else { 48000 };
        let mut tracks = vec![];
        let mut ready = true;
        for (i, enabled) in self.sources.into_iter().enumerate() {
            if !enabled {
                continue;
            }
            let device = &mut self.devices[i];
            if device.as_ref().is_some_and(|t| {
                matches!(
                    t.heartbeat.try_send(()),
                    Err(std::sync::mpsc::TrySendError::Disconnected(_))
                )
            }) {
                *device = None;
            }
            let tap = device.get_or_insert_with(|| Tap::start(i == 1));
            if let Some(data) = tap.buffer.lock().unwrap().take(live, rate)? {
                tracks.push(data)
            } else {
                ready = false
            }
        }
        ensure!(self.sources.contains(&true), "Audio not approved");
        let bytes: Vec<_> = mix(&tracks)
            .into_iter()
            .flat_map(i16::to_le_bytes)
            .collect();
        Ok(json!({"rate":if ready {rate}else{0},"pcm":STANDARD.encode(bytes)}))
    }
}
fn mix(tracks: &[Vec<i16>]) -> Vec<i16> {
    let len = tracks.iter().map(Vec::len).max().unwrap_or(0);
    let mut output = vec![0i16; len];
    for track in tracks {
        for (dst, src) in output.iter_mut().rev().zip(track.iter().rev()) {
            *dst = dst.saturating_add(*src / tracks.len() as i16);
        }
    }
    output
}

#[test]
fn audio_has_bounded_independent_consumers() -> Result<()> {
    let mut b = Buffer {
        rate: 48000,
        ..Default::default()
    };
    b.add(&[1f32; 200], 1);
    assert!(b.take(false, 48000)?.unwrap().is_empty());
    b.take(true, 24000)?;
    b.add(&[0.5f32; 25000], 1);
    assert_eq!(b.take(true, 24000)?.unwrap().len(), 9600);
    assert_eq!(b.take(false, 48000)?.unwrap().len(), 19200);
    assert!(b.take(true, 24000)?.unwrap().is_empty());
    assert_eq!(mix(&[vec![100, 10000], vec![20000]]), vec![50, 15000]);
    assert_eq!(mix(&[vec![10000]]), vec![10000]);
    assert!(Audio::default().read(true).is_err());
    b.failed = true;
    assert!(b.take(false, 48000).is_err());
    Ok(())
}
