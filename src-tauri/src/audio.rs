//! Microphone capture. The cpal stream lives on its own thread (it is not Send on every
//! platform); we collect mono f32 samples and report a live level for the mic pill.

use anyhow::{anyhow, Result};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use std::io::Cursor;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;

pub const TARGET_RATE: u32 = 16_000;

pub struct Recorder {
    stop_tx: mpsc::Sender<()>,
    samples: Arc<Mutex<Vec<f32>>>,
    sample_rate: u32,
    /// Peak level of the most recent buffer, 0..=1000.
    pub level: Arc<AtomicU32>,
    handle: Option<JoinHandle<()>>,
}

pub struct Recording {
    pub samples: Vec<f32>,
    pub sample_rate: u32,
}

impl Recording {
    pub fn seconds(&self) -> f32 {
        self.samples.len() as f32 / self.sample_rate.max(1) as f32
    }
}

impl Recorder {
    pub fn start() -> Result<Self> {
        let samples = Arc::new(Mutex::new(Vec::with_capacity(TARGET_RATE as usize * 30)));
        let level = Arc::new(AtomicU32::new(0));
        let (stop_tx, stop_rx) = mpsc::channel::<()>();
        let (ready_tx, ready_rx) = mpsc::channel::<Result<u32>>();

        let s = samples.clone();
        let l = level.clone();
        let handle = std::thread::spawn(move || {
            let built = build_stream(s, l);
            match built {
                Ok((stream, rate)) => {
                    if let Err(e) = stream.play() {
                        let _ = ready_tx.send(Err(anyhow!("could not start microphone: {e}")));
                        return;
                    }
                    let _ = ready_tx.send(Ok(rate));
                    // Block until stop() is called (or the Recorder is dropped).
                    let _ = stop_rx.recv();
                    drop(stream);
                }
                Err(e) => {
                    let _ = ready_tx.send(Err(e));
                }
            }
        });

        let sample_rate = ready_rx
            .recv()
            .map_err(|_| anyhow!("microphone thread ended early"))??;

        Ok(Self { stop_tx, samples, sample_rate, level, handle: Some(handle) })
    }

    /// Take the samples collected so far without stopping the recording.
    pub fn drain_samples(&self) -> (Vec<f32>, u32) {
        let drained = std::mem::take(&mut *self.samples.lock().unwrap());
        (drained, self.sample_rate)
    }

    pub fn stop(mut self) -> Recording {
        let _ = self.stop_tx.send(());
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
        let samples = std::mem::take(&mut *self.samples.lock().unwrap());
        Recording { samples, sample_rate: self.sample_rate }
    }
}

fn build_stream(
    samples: Arc<Mutex<Vec<f32>>>,
    level: Arc<AtomicU32>,
) -> Result<(cpal::Stream, u32)> {
    let host = cpal::default_host();
    let device = host
        .default_input_device()
        .ok_or_else(|| anyhow!("no microphone found"))?;
    let config = device.default_input_config()?;
    let rate = config.sample_rate().0;
    let channels = config.channels() as usize;
    let err_fn = |e| eprintln!("microphone error: {e}");

    macro_rules! input {
        ($t:ty, $conv:expr) => {{
            let s = samples.clone();
            let l = level.clone();
            device.build_input_stream(
                &config.clone().into(),
                move |data: &[$t], _: &cpal::InputCallbackInfo| {
                    let mut peak = 0f32;
                    let mut buf = s.lock().unwrap();
                    for frame in data.chunks(channels) {
                        let sum: f32 = frame.iter().map(|v| $conv(*v)).sum();
                        let mono = sum / channels as f32;
                        peak = peak.max(mono.abs());
                        buf.push(mono);
                    }
                    l.store((peak.min(1.0) * 1000.0) as u32, Ordering::Relaxed);
                },
                err_fn,
                None,
            )?
        }};
    }

    let stream = match config.sample_format() {
        cpal::SampleFormat::F32 => input!(f32, |v: f32| v),
        cpal::SampleFormat::I16 => input!(i16, |v: i16| v as f32 / i16::MAX as f32),
        cpal::SampleFormat::U16 => input!(u16, |v: u16| (v as f32 - 32768.0) / 32768.0),
        other => return Err(anyhow!("unsupported microphone format {other:?}")),
    };
    Ok((stream, rate))
}

// ---------------------------------------------------------------------------
// NoteRecorder: captures mic + system audio (WASAPI loopback) for the notetaker.
// ---------------------------------------------------------------------------

pub struct NoteRecorder {
    stop_tx: mpsc::Sender<()>,
    mic_samples: Arc<Mutex<Vec<f32>>>,
    sys_samples: Arc<Mutex<Vec<f32>>>,
    mic_rate: u32,
    sys_rate: u32,
    pub level: Arc<AtomicU32>,
    handle: Option<JoinHandle<()>>,
    pub has_loopback: bool,
}

impl NoteRecorder {
    pub fn start() -> Result<Self> {
        let mic_samples = Arc::new(Mutex::new(Vec::with_capacity(TARGET_RATE as usize * 30)));
        let sys_samples = Arc::new(Mutex::new(Vec::with_capacity(TARGET_RATE as usize * 30)));
        let level = Arc::new(AtomicU32::new(0));
        let (stop_tx, stop_rx) = mpsc::channel::<()>();
        let (ready_tx, ready_rx) = mpsc::channel::<Result<(u32, u32, bool)>>();

        let ms = mic_samples.clone();
        let ss = sys_samples.clone();
        let l = level.clone();
        let handle = std::thread::spawn(move || {
            let mic = build_stream(ms, l);
            let (mic_stream, mic_rate) = match mic {
                Ok(v) => v,
                Err(e) => { let _ = ready_tx.send(Err(e)); return; }
            };
            if let Err(e) = mic_stream.play() {
                let _ = ready_tx.send(Err(anyhow!("could not start microphone: {e}")));
                return;
            }

            let loopback = build_loopback_stream(ss);
            let (sys_stream, sys_rate, has_lb) = match loopback {
                Ok((stream, rate)) => {
                    if let Err(e) = stream.play() {
                        eprintln!("loopback play failed: {e}");
                        (None, 0, false)
                    } else {
                        (Some(stream), rate, true)
                    }
                }
                Err(e) => {
                    eprintln!("loopback not available: {e}");
                    (None, 0, false)
                }
            };

            let _ = ready_tx.send(Ok((mic_rate, sys_rate, has_lb)));
            let _ = stop_rx.recv();
            drop(mic_stream);
            drop(sys_stream);
        });

        let (mic_rate, sys_rate, has_loopback) = ready_rx
            .recv()
            .map_err(|_| anyhow!("note recorder thread ended early"))??;

        Ok(Self { stop_tx, mic_samples, sys_samples, mic_rate, sys_rate, level, handle: Some(handle), has_loopback })
    }

    pub fn drain_samples(&self) -> (Vec<f32>, u32) {
        let mic = std::mem::take(&mut *self.mic_samples.lock().unwrap());
        if !self.has_loopback {
            return (mic, self.mic_rate);
        }
        let sys = std::mem::take(&mut *self.sys_samples.lock().unwrap());
        (mix_streams(&mic, self.mic_rate, &sys, self.sys_rate), TARGET_RATE)
    }

    pub fn stop(mut self) -> Recording {
        let _ = self.stop_tx.send(());
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
        let mic = std::mem::take(&mut *self.mic_samples.lock().unwrap());
        if !self.has_loopback {
            return Recording { samples: mic, sample_rate: self.mic_rate };
        }
        let sys = std::mem::take(&mut *self.sys_samples.lock().unwrap());
        Recording { samples: mix_streams(&mic, self.mic_rate, &sys, self.sys_rate), sample_rate: TARGET_RATE }
    }
}

fn build_loopback_stream(
    samples: Arc<Mutex<Vec<f32>>>,
) -> Result<(cpal::Stream, u32)> {
    let host = cpal::default_host();
    let device = host
        .default_output_device()
        .ok_or_else(|| anyhow!("no output device found for loopback"))?;
    let config = device.default_output_config()?;
    let rate = config.sample_rate().0;
    let channels = config.channels() as usize;
    let err_fn = |e| eprintln!("loopback error: {e}");

    macro_rules! loopback {
        ($t:ty, $conv:expr) => {{
            let s = samples.clone();
            device.build_input_stream(
                &config.clone().into(),
                move |data: &[$t], _: &cpal::InputCallbackInfo| {
                    let mut buf = s.lock().unwrap();
                    for frame in data.chunks(channels) {
                        let sum: f32 = frame.iter().map(|v| $conv(*v)).sum();
                        buf.push(sum / channels as f32);
                    }
                },
                err_fn,
                None,
            )?
        }};
    }

    let stream = match config.sample_format() {
        cpal::SampleFormat::F32 => loopback!(f32, |v: f32| v),
        cpal::SampleFormat::I16 => loopback!(i16, |v: i16| v as f32 / i16::MAX as f32),
        cpal::SampleFormat::U16 => loopback!(u16, |v: u16| (v as f32 - 32768.0) / 32768.0),
        other => return Err(anyhow!("unsupported loopback format {other:?}")),
    };
    Ok((stream, rate))
}

fn mix_streams(mic: &[f32], mic_rate: u32, sys: &[f32], sys_rate: u32) -> Vec<f32> {
    let mic16 = resample_linear(mic, mic_rate, TARGET_RATE);
    let sys16 = resample_linear(sys, sys_rate, TARGET_RATE);
    let len = mic16.len().max(sys16.len());
    (0..len)
        .map(|i| {
            let m = mic16.get(i).copied().unwrap_or(0.0);
            let s = sys16.get(i).copied().unwrap_or(0.0);
            (m + s).clamp(-1.0, 1.0)
        })
        .collect()
}

/// Resample to 16 kHz mono and encode as a 16-bit WAV, which is what Whisper expects.
pub fn to_wav_16k(rec: &Recording) -> Result<Vec<u8>> {
    let resampled = resample_linear(&rec.samples, rec.sample_rate, TARGET_RATE);
    let spec = hound::WavSpec {
        channels: 1,
        sample_rate: TARGET_RATE,
        bits_per_sample: 16,
        sample_format: hound::SampleFormat::Int,
    };
    let mut cursor = Cursor::new(Vec::with_capacity(resampled.len() * 2 + 44));
    {
        let mut w = hound::WavWriter::new(&mut cursor, spec)?;
        for s in resampled {
            w.write_sample((s.clamp(-1.0, 1.0) * i16::MAX as f32) as i16)?;
        }
        w.finalize()?;
    }
    Ok(cursor.into_inner())
}

fn resample_linear(input: &[f32], from: u32, to: u32) -> Vec<f32> {
    if from == to || input.is_empty() {
        return input.to_vec();
    }
    let ratio = from as f64 / to as f64;
    let out_len = (input.len() as f64 / ratio) as usize;
    (0..out_len)
        .map(|i| {
            let pos = i as f64 * ratio;
            let idx = pos as usize;
            let frac = (pos - idx as f64) as f32;
            let a = input[idx.min(input.len() - 1)];
            let b = input[(idx + 1).min(input.len() - 1)];
            a + (b - a) * frac
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resample_halves_length() {
        let input: Vec<f32> = (0..32_000).map(|i| (i as f32 / 100.0).sin()).collect();
        let out = resample_linear(&input, 32_000, 16_000);
        assert_eq!(out.len(), 16_000);
    }

    #[test]
    fn wav_has_header_and_samples() {
        let rec = Recording { samples: vec![0.0; 48_000], sample_rate: 48_000 };
        let wav = to_wav_16k(&rec).unwrap();
        assert_eq!(&wav[0..4], b"RIFF");
        assert_eq!(wav.len(), 44 + 16_000 * 2);
    }
}
