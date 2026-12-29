//! Reject error documents, mismatched formats and incomplete frames natively.
//! The player decodes the complete in-memory stream before starting playback.
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::Value;

pub(super) const MAX_AUDIO: usize = 8 * 1024 * 1024;
pub(super) const MAX_JSON: usize = 12 * 1024 * 1024;
pub(super) const TOO_LARGE: &str = "ttsTooLarge";
const INVALID: &str = "ttsAudio";

pub(super) fn valid_path(path: &str) -> bool {
    path.len() <= 256
        && path.split('.').count() <= 12
        && path.split('.').all(|part| {
            !part.is_empty()
                && part
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-'))
        })
}

pub(super) fn decode(
    raw: Vec<u8>,
    format: &str,
    path: Option<&str>,
) -> Result<Vec<u8>, &'static str> {
    let bytes = if let Some(path) = path {
        if raw.len() > MAX_JSON {
            return Err(TOO_LARGE);
        }
        let root: Value = serde_json::from_slice(&raw).map_err(|_| "ttsAudioPath")?;
        let encoded = path
            .split('.')
            .try_fold(&root, |value, key| value.get(key))
            .and_then(Value::as_str)
            .ok_or("ttsAudioPath")?;
        if encoded.len() > MAX_AUDIO.div_ceil(3) * 4 {
            return Err(TOO_LARGE);
        }
        if encoded.contains("://") || encoded.starts_with("data:") {
            return Err("ttsBase64");
        }
        STANDARD.decode(encoded).map_err(|_| "ttsBase64")?
    } else {
        raw
    };
    if bytes.len() > MAX_AUDIO {
        return Err(TOO_LARGE);
    }
    let seconds = match format {
        "wav" => wav(&bytes),
        "mp3" => mp3(&bytes),
        _ => None,
    }
    .ok_or(INVALID)?;
    if seconds > 600.0 {
        return Err(TOO_LARGE);
    }
    Ok(bytes)
}

fn wav(data: &[u8]) -> Option<f64> {
    if data.get(..4) != Some(b"RIFF") || data.get(8..12) != Some(b"WAVE") {
        return None;
    }
    let uint = |bytes: &[u8]| u32::from_le_bytes(bytes[..4].try_into().unwrap()) as usize;
    let short = |bytes: &[u8]| u16::from_le_bytes([bytes[0], bytes[1]]) as usize;
    // Streaming PCM encoders can omit both lengths until the stream ends.
    let streaming = |n| matches!(n, 0 | 0xffff_ffff);
    let riff = uint(&data[4..]);
    if !streaming(riff) && riff != data.len() - 8 {
        return None;
    }
    let mut data = &data[12..];
    let mut align = 0;
    let mut rate = 0;
    while data.len() >= 8 {
        let tag = &data[..4];
        let mut size = uint(&data[4..]);
        data = &data[8..];
        if tag == b"data" && streaming(size) && streaming(riff) {
            size = data.len();
        }
        if size > data.len() {
            return None;
        }
        if tag == b"fmt " {
            if size < 16 || align != 0 {
                return None;
            }
            let codec = short(data);
            let channels = short(&data[2..]);
            rate = uint(&data[4..]);
            align = short(&data[12..]);
            let bits = short(&data[14..]);
            if !matches!(codec, 1 | 3 | 0xfffe)
                || !(1..=8).contains(&channels)
                || !(8000..=192000).contains(&rate)
                || !matches!(bits, 8 | 16 | 24 | 32 | 64)
                || align != channels * (bits / 8)
                || uint(&data[8..]) != rate * align
            {
                return None;
            }
        } else if tag == b"data" {
            if align == 0 || size < align || !size.is_multiple_of(align) {
                return None;
            }
            return Some(size as f64 / (rate * align) as f64);
        }
        data = data.get(size + size % 2..)?;
    }
    None
}

fn mp3(mut data: &[u8]) -> Option<f64> {
    if data.starts_with(b"ID3") {
        if data.len() < 10 || data[6..10].iter().any(|b| *b > 127) {
            return None;
        }
        let len = data[6..10]
            .iter()
            .fold(0usize, |n, b| n * 128 + usize::from(*b));
        let footer = if data[3] == 4 && data[5] & 0x10 != 0 {
            10
        } else {
            0
        };
        data = data.get(10 + len + footer..)?;
    }
    if data.len() >= 128 && data[data.len() - 128..].starts_with(b"TAG") {
        data = &data[..data.len() - 128];
    }
    let mut samples = 0usize;
    let mut sample_rate = 0;
    while data.len() >= 4 {
        let version = (data[1] >> 3) & 3;
        let index = (data[2] >> 4) as usize;
        let rate = ((data[2] >> 2) & 3) as usize;
        if data[0] != 0xff
            || data[1] & 0xe6 != 0xe2
            || version == 1
            || !(1..=14).contains(&index)
            || rate == 3
        {
            return None;
        }
        let hz = [44100usize, 48000, 32000][rate] >> [2, 0, 1, 0][version as usize];
        let kbps = if version == 3 {
            [
                0usize, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320,
            ][index]
        } else {
            [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160][index]
        };
        let coefficient = if version == 3 { 144000 } else { 72000 };
        let size = coefficient * kbps / hz + usize::from(data[2] & 2 != 0);
        data = data.get(size..)?;
        if sample_rate != 0 && sample_rate != hz {
            return None;
        }
        sample_rate = hz;
        samples += if version == 3 { 1152 } else { 576 };
    }
    if samples == 0 || !data.is_empty() {
        return None;
    }
    Some(samples as f64 / sample_rate as f64)
}

#[cfg(test)]
pub(super) fn silence() -> Vec<u8> {
    let mut wav = b"RIFF\x28\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0".to_vec();
    wav.extend(24000u32.to_le_bytes());
    wav.extend(48000u32.to_le_bytes());
    wav.extend(b"\x02\0\x10\0data\x04\0\0\0\0\0\0\0");
    wav
}

#[cfg(test)]
#[test]
fn validates_frames_and_never_follows_a_returned_link() {
    let mut wav = silence();
    assert!(decode(wav.clone(), "wav", None).is_ok());
    assert!(decode(wav.clone(), "mp3", None).is_err());
    wav.pop();
    assert!(decode(wav, "wav", None).is_err());
    let mut frame = vec![0xff, 0xfb, 0x90, 0];
    frame.resize(417, 0);
    assert!(decode(frame.clone(), "mp3", None).is_ok());
    let mut low_rate = vec![0xff, 0xe3, 0x18, 0];
    low_rate.resize(72, 0);
    assert_eq!(
        decode(low_rate.repeat(8334), "mp3", None).unwrap_err(),
        TOO_LARGE
    );
    frame.pop();
    assert!(decode(frame, "mp3", None).is_err());
    for bad in ["", "ID3", "{}", "no!", "https://example.invalid/sound"] {
        let json = serde_json::json!({"audio":bad}).to_string();
        assert!(decode(json.into_bytes(), "wav", Some("audio")).is_err());
    }
    assert!(decode(b"{}".to_vec(), "wav", Some("data.audio")).is_err());
}
