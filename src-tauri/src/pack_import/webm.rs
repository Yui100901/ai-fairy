//! Bounded WebM track separation. Keep compressed video blocks (including
//! BlockAdditions carrying alpha) intact. Never hand an audio decoder or
//! unrelated attachments, scripts, indexes or tags to the video element.
const INVALID: &str = "WebM 文件损坏或结构不受支持";
type Result<T> = std::result::Result<T, &'static str>;
const SEGMENT: u64 = 0x18538067;
const INFO: u64 = 0x1549a966;
const TRACKS: u64 = 0x1654ae6b;
const CLUSTER: u64 = 0x1f43b675;

#[derive(Clone, Copy)]
struct Element<'a> {
    id: u64,
    raw: &'a [u8],
    data: &'a [u8],
}

fn vint(data: &[u8], id: bool) -> Result<(u64, usize)> {
    let byte = *data.first().ok_or(INVALID)?;
    let count = byte.leading_zeros() as usize + 1;
    if count > if id { 4 } else { 8 } {
        return Err(INVALID);
    }
    let n = unsigned(data.get(..count).ok_or(INVALID)?)?;
    Ok((if id { n } else { n ^ (1 << (7 * count)) }, count))
}

fn unsigned(data: &[u8]) -> Result<u64> {
    if data.is_empty() || data.len() > 8 {
        return Err(INVALID);
    }
    Ok(data.iter().fold(0, |n, b| (n << 8) | u64::from(*b)))
}

fn elements(mut data: &[u8]) -> Result<Vec<Element<'_>>> {
    let mut out = Vec::new();
    while !data.is_empty() {
        if out.len() >= 16384 {
            return Err(INVALID);
        }
        let (id, i) = vint(data, true)?;
        let (size, n) = vint(&data[i..], false)?;
        let start = i + n;
        let end = if id == SEGMENT && size == (1 << (7 * n)) - 1 {
            data.len()
        } else {
            start
                .checked_add(usize::try_from(size).map_err(|_| INVALID)?)
                .ok_or(INVALID)?
        };
        let raw = data.get(..end).ok_or(INVALID)?;
        out.push(Element {
            id,
            raw,
            data: &raw[start..],
        });
        data = &data[end..];
    }
    Ok(out)
}

fn field<'a>(items: &[Element<'a>], id: u64) -> Result<&'a [u8]> {
    let mut matches = items.iter().filter(|item| item.id == id);
    let item = matches.next().ok_or(INVALID)?;
    if matches.next().is_some() {
        return Err(INVALID);
    }
    Ok(item.data)
}

fn group(out: &mut Vec<u8>, id: u64, content: &[u8]) {
    // Every container we emit has a four-byte ID. Input clips are <= 16 MiB.
    out.extend((id as u32).to_be_bytes());
    out.extend((0x10000000 | content.len() as u32).to_be_bytes());
    out.extend(content);
}

struct Track {
    number: u64,
    content: Vec<u8>,
    blocks: usize,
}

impl Track {
    fn assemble(&mut self, segment: &[Element<'_>]) -> Result<()> {
        for element in segment.iter().filter(|entry| entry.id == CLUSTER) {
            let fields = elements(element.data)?;
            let start = self.blocks;
            let mut cluster = Vec::new();
            for field in &fields {
                if field.id == 0xe7 {
                    cluster.extend(field.raw);
                }
            }
            for entry in fields {
                let block = match entry.id {
                    0xa3 => entry.data,
                    0xa0 => field(&elements(entry.data)?, 0xa1)?,
                    _ => continue,
                };
                let (number, bytes) = vint(block, false)?;
                if number != self.number {
                    continue;
                }
                if block.len() <= bytes + 3 {
                    return Err(INVALID);
                }
                self.blocks += 1;
                if self.blocks > 7200 {
                    return Err("单条轨道最多支持 7200 个数据块");
                }
                cluster.extend(entry.raw);
            }
            if self.blocks != start {
                group(&mut self.content, CLUSTER, &cluster);
            }
        }
        if self.blocks == 0 {
            return Err("轨道缺少可播放数据");
        }
        Ok(())
    }

    fn output(self, header: &[u8]) -> Vec<u8> {
        let mut output = header.to_owned();
        group(&mut output, SEGMENT, &self.content);
        output
    }
}

pub(super) struct Media {
    pub video: Vec<u8>,
    pub audio: Option<Vec<u8>>,
    pub muted: bool,
}

pub(super) fn split(data: &[u8]) -> Result<Media> {
    let top = elements(data)?;
    let header = top.first().filter(|e| e.id == 0x1a45dfa3).ok_or(INVALID)?;
    if header.data.len() > 1024 || field(&elements(header.data)?, 0x4282)? != b"webm" {
        return Err(INVALID);
    }
    let segment = elements(field(&top, SEGMENT)?)?;
    let metadata = field(&segment, INFO)?;
    let tracks = field(&segment, TRACKS)?;
    if metadata.len() > 65536 || tracks.len() > 262144 {
        return Err(INVALID);
    }
    let info = elements(metadata)?;
    if info.iter().any(|e| e.id == 0x4489) {
        let ticks = match field(&info, 0x4489)? {
            bytes if bytes.len() == 4 => {
                f64::from(f32::from_be_bytes(bytes.try_into().map_err(|_| INVALID)?))
            }
            bytes => f64::from_be_bytes(bytes.try_into().map_err(|_| INVALID)?),
        };
        let scale = if info.iter().any(|e| e.id == 0x2ad7b1) {
            unsigned(field(&info, 0x2ad7b1)?)?
        } else {
            1_000_000
        };
        let seconds = ticks * scale as f64 / 1_000_000_000.0;
        if !seconds.is_finite() || seconds <= 0.0 || seconds > 120.0 {
            return Err("视频时长无效或超过 120 秒");
        }
    }
    let timing: Vec<u8> = info
        .iter()
        .filter(|e| matches!(e.id, 0x2ad7b1 | 0x4489 | 0x4d80 | 0x5741))
        .flat_map(|e| e.raw.iter().copied())
        .collect();
    let mut video = None;
    let mut audio = None;
    let mut has_audio = false;
    let mut numbers = std::collections::HashSet::new();
    for entry in elements(tracks)?.into_iter().filter(|e| e.id == 0xae) {
        let track = elements(entry.data)?;
        let number = unsigned(field(&track, 0xd7)?)?;
        if number == 0 || numbers.len() >= 16 || !numbers.insert(number) {
            return Err(INVALID);
        }
        let codec = field(&track, 0x86).unwrap_or_default();
        let mut content = Vec::new();
        group(&mut content, INFO, &timing);
        group(&mut content, TRACKS, entry.raw);
        let stream = Track {
            number,
            content,
            blocks: 0,
        };
        match unsigned(field(&track, 0x83)?)? {
            1 => {
                if video.is_some() || !matches!(codec, b"V_VP8" | b"V_VP9") {
                    return Err("请使用单路 VP8 或 VP9 WebM 画面");
                }
                let dimensions = elements(field(&track, 0xe0)?)?;
                let width = unsigned(field(&dimensions, 0xb0)?)?;
                let height = unsigned(field(&dimensions, 0xba)?)?;
                if !(1..=1920).contains(&width)
                    || !(1..=1920).contains(&height)
                    || width * height > 1920 * 1080
                {
                    return Err("视频尺寸超出 1920 × 1080 像素预算");
                }
                video = Some(stream);
            }
            2 => {
                has_audio = true;
                if audio.is_none() && matches!(codec, b"A_OPUS" | b"A_VORBIS") {
                    audio = Some(stream);
                }
            }
            _ => {}
        }
    }
    let mut video = video.ok_or("WebM 缺少画面轨道")?;
    video.assemble(&segment)?;
    let audio = audio.and_then(|mut stream| {
        stream.assemble(&segment).ok()?;
        Some(stream.output(header.raw))
    });
    Ok(Media {
        video: video.output(header.raw),
        muted: has_audio && audio.is_none(),
        audio,
    })
}
