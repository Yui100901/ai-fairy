//! The first macOS release accepts one thin arm64 executable. A digest alone
//! cannot distinguish another platform, a library or a newer deployment target.
use std::io::{Read, Seek, SeekFrom};

const INVALID: &str = "需要 macOS 13.0、Apple 芯片 arm64 的独立运行时模板。";
const MAGIC: u32 = 0xfeed_facf;
const ARM64: u32 = 0x0100_000c;
const EXECUTE: u32 = 2;
const BUILD: u32 = 0x32;
const MAIN: u32 = 0x8000_0028;
const MACOS: u32 = 1;
const MINIMUM: u32 = 13 << 16;

fn word(bytes: &[u8], at: usize) -> Result<u32, &'static str> {
    let field = bytes.get(at..at + 4).ok_or(INVALID)?;
    Ok(u32::from_le_bytes(field.try_into().unwrap()))
}

// Inspect both the template and the final signed executable. Read just the
// fixed header and fields of interest, regardless of executable size.
pub(super) fn check(mut file: impl Read + Seek) -> Result<(), &'static str> {
    let size = file.seek(SeekFrom::End(0)).map_err(|_| INVALID)?;
    file.rewind().map_err(|_| INVALID)?;
    let mut header = [0; 32];
    file.read_exact(&mut header).map_err(|_| INVALID)?;
    if word(&header, 0)? != MAGIC
        || word(&header, 4)? != ARM64
        || word(&header, 8)? & 0xff != 0
        || word(&header, 12)? != EXECUTE
    {
        return Err(INVALID);
    }
    let count = word(&header, 16)?;
    let total = word(&header, 20)? as usize;
    if !(2..=4096).contains(&count) || 32 + total as u64 > size {
        return Err(INVALID);
    }
    let mut remaining = total;
    let mut version = false;
    let mut entry = false;
    for _ in 0..count {
        let mut command = [0; 24];
        file.read_exact(&mut command[..8]).map_err(|_| INVALID)?;
        let kind = word(&command, 0)?;
        let len = word(&command, 4)? as usize;
        let used = if matches!(kind, BUILD | MAIN) { 24 } else { 8 };
        if len < used || !len.is_multiple_of(8) || len > remaining {
            return Err(INVALID);
        }
        file.read_exact(&mut command[8..used])
            .map_err(|_| INVALID)?;
        file.seek_relative((len - used) as i64)
            .map_err(|_| INVALID)?;
        if kind == BUILD {
            if version
                || word(&command, 8)? != MACOS
                || word(&command, 12)? != MINIMUM
                || word(&command, 20)? as usize != (len - 24) / 8
            {
                return Err(INVALID);
            }
            version = true;
        } else if kind == MAIN {
            if entry || len != 24 {
                return Err(INVALID);
            }
            let offset = u64::from_le_bytes(command[8..16].try_into().unwrap());
            if !offset.is_multiple_of(4) || !(32 + total as u64..=size - 4).contains(&offset) {
                return Err(INVALID);
            }
            entry = true;
        }
        remaining -= len;
    }
    if !version || !entry || remaining != 0 {
        return Err(INVALID);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn requires_a_complete_arm64_macos_13_entry_point() {
        let words = [
            MAGIC, ARM64, 0, EXECUTE, 2, 48, 0, 0, BUILD, 24, MACOS, MINIMUM, MINIMUM, 0, MAIN, 24,
            80, 0, 0, 0, 0,
        ];
        let bytes = |words: &[u32]| {
            words
                .iter()
                .flat_map(|w| w.to_le_bytes())
                .collect::<Vec<_>>()
        };
        let good = bytes(&words);
        let check = |bytes: &[u8]| super::check(std::io::Cursor::new(bytes));
        check(&good).unwrap();
        // The linker also emits other load commands and build-tool records.
        let mut linked = words.to_vec();
        linked[4] = 3;
        linked[5] = 72;
        linked[9] = 32;
        linked[13] = 1;
        linked[16] = 104;
        linked.splice(14..14, [3, 0, 0x1d, 16, 0, 0]);
        let mut reader = std::io::BufReader::new(std::io::Cursor::new(bytes(&linked)));
        super::check(&mut reader).unwrap();
        assert_eq!(reader.stream_position().unwrap(), 104);
        for len in 0..good.len() {
            assert!(check(&good[..len]).is_err(), "{len}");
        }
        for (i, value) in [
            (0, 0xcafe_babe),
            (1, 0x0100_0007),
            (2, 2),
            (3, 6),
            (4, u32::MAX),
            (5, u32::MAX),
            (8, 0),
            (9, 0),
            (9, 16),
            (10, 2),
            (11, 14 << 16),
            (13, 1),
            (14, BUILD),
            (15, 8),
            (16, 0),
            (16, 81),
            (17, 1),
        ] {
            let mut bad = words;
            bad[i] = value;
            assert!(check(&bytes(&bad)).is_err(), "{i}, {value}");
        }
    }
}
