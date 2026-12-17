//! Streaming AVC to seekable ISO BMFF. Keep just one unfinished sample, so its
//! duration comes from the next presentation time or the explicit stop marker.
use anyhow::{Context, Result, ensure};
use mp4::{AvcConfig, Mp4Config, Mp4Sample, Mp4Writer};
use std::fs::File;

pub struct Mux {
    writer: Mp4Writer<File>,
    pending: Option<Mp4Sample>,
    buf: Vec<u8>,
    config: Option<AvcConfig>,
    count: u32,
    end: Option<u32>,
}

impl Mux {
    pub fn new(file: File) -> Result<Self> {
        let config = Mp4Config {
            major_brand: "isom".parse()?,
            minor_version: 512,
            compatible_brands: vec![
                "isom".parse()?,
                "iso2".parse()?,
                "avc1".parse()?,
                "mp41".parse()?,
            ],
            timescale: 1000,
        };
        Ok(Self {
            writer: Mp4Writer::write_start(file, &config)?,
            pending: None,
            buf: vec![],
            config: None,
            count: 0,
            end: None,
        })
    }
    pub fn push(&mut self, data: &[u8]) -> Result<()> {
        self.buf.extend_from_slice(data);
        let mut consumed = 0;
        while self.buf.len() - consumed >= 13 {
            let header = &self.buf[consumed..consumed + 13];
            let n = u32::from_be_bytes(header[..4].try_into()?) as usize;
            ensure!(n <= 3 * 1024 * 1024 && self.end.is_none());
            if self.buf.len() - consumed < 13 + n {
                break;
            }
            let ms = u32::from_be_bytes(header[4..8].try_into()?);
            let kind = header[8];
            let width = u16::from_be_bytes(header[9..11].try_into()?);
            let height = u16::from_be_bytes(header[11..13].try_into()?);
            ensure!((2..=1920).contains(&width) && (2..=1080).contains(&height) && ms <= 3_610_000);
            if let Some(c) = &self.config {
                ensure!(width == c.width && height == c.height)
            }
            if let Some(mut sample) = self.pending.take() {
                ensure!(u64::from(ms) > sample.start_time, "Non-monotonic recording");
                sample.duration = ms - sample.start_time as u32;
                self.writer.write_sample(1, &sample)?;
            } else {
                ensure!(ms == 0 && kind == 1, "Missing initial keyframe")
            }
            consumed += 13;
            if kind == 2 {
                ensure!(n == 0);
                self.end = Some(ms);
                break;
            }
            ensure!(kind <= 1 && self.count < 50_000);
            let raw = &self.buf[consumed..consumed + n];
            let mut bytes = Vec::with_capacity(n);
            let mut sps = None;
            let mut pps = None;
            let mut idr = false;
            let mut slice = false;
            let mut pos = 0;
            // Both three and four byte start codes occur in Annex B.
            while pos < n {
                let start = raw[pos..]
                    .iter()
                    .position(|&b| b != 0)
                    .context("Missing NAL")?
                    + pos;
                ensure!(start >= pos + 2 && raw[start] == 1 && start + 1 < n);
                let from = start + 1;
                pos = raw[from..]
                    .windows(3)
                    .position(|w| w == [0, 0, 1])
                    .map_or(n, |i| from + i);
                let mut end = pos;
                while end > from && raw[end - 1] == 0 {
                    end -= 1
                }
                ensure!(end > from);
                let nal = &raw[from..end];
                match nal[0] & 31 {
                    7 => {
                        ensure!((4..=4096).contains(&nal.len()));
                        sps = Some(nal);
                        continue;
                    }
                    8 => {
                        ensure!((2..=4096).contains(&nal.len()));
                        pps = Some(nal);
                        continue;
                    }
                    5 => idr = true,
                    1 => slice = true,
                    6 | 9 | 12 => {}
                    _ => anyhow::bail!("Unexpected NAL"),
                }
                bytes.extend_from_slice(&(nal.len() as u32).to_be_bytes());
                bytes.extend_from_slice(nal);
            }
            consumed += n;
            ensure!(idr == (kind == 1) && (idr || slice));
            if let Some(c) = &self.config {
                ensure!(
                    sps.is_none_or(|v| v == c.seq_param_set)
                        && pps.is_none_or(|v| v == c.pic_param_set)
                );
            } else {
                let c = AvcConfig {
                    width,
                    height,
                    seq_param_set: sps.context("Missing SPS")?.into(),
                    pic_param_set: pps.context("Missing PPS")?.into(),
                };
                self.writer.add_track(&c.clone().into())?;
                self.config = Some(c);
            }
            self.pending = Some(Mp4Sample {
                start_time: ms.into(),
                duration: 0,
                rendering_offset: 0,
                is_sync: idr,
                bytes: bytes.into(),
            });
            self.count += 1;
        }
        self.buf.drain(..consumed);
        Ok(())
    }
    pub fn finish(mut self) -> Result<u32> {
        ensure!(
            self.buf.is_empty() && self.pending.is_none() && self.count > 0,
            "Truncated recording"
        );
        let end = self.end.context("Missing stop marker")?;
        self.writer.write_end()?;
        self.writer.into_writer().sync_all()?;
        Ok(end)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reject_invalid() -> Result<()> {
        let mut mux = Mux::new(tempfile::tempfile()?)?;
        assert!(mux.push(&[255; 13]).is_err());
        let mut mux = Mux::new(tempfile::tempfile()?)?;
        mux.push(&[0; 12])?;
        assert!(mux.finish().is_err());
        Ok(())
    }
    #[test]
    #[ignore = "run with rust/qa-movie.sh"]
    fn native_fixture() -> Result<()> {
        let input = std::env::var_os("ZOOP_AVC").context("Input")?;
        let bytes = std::fs::read(input)?;
        let out = std::env::var_os("ZOOP_MP4").context("Output")?;
        crate::recording::fixture_transfer(&bytes, std::path::Path::new(&out))?;
        let mut broken = bytes.clone();
        let second = 13 + u32::from_be_bytes(bytes[..4].try_into()?) as usize;
        broken[second + 4..second + 8].fill(0);
        assert!(Mux::new(tempfile::tempfile()?)?.push(&broken).is_err());
        Ok(())
    }
}
