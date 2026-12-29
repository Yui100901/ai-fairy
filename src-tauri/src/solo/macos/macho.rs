//! The first macOS release accepts one thin arm64 executable. A digest alone
//! cannot distinguish another platform, a library or a newer deployment target.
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

pub(super) fn check(image: &[u8]) -> Result<(), &'static str> {
    if image.len() < 32
        || word(image, 0)? != MAGIC
        || word(image, 4)? != ARM64
        || word(image, 8)? & 0xff != 0
        || word(image, 12)? != EXECUTE
    {
        return Err(INVALID);
    }
    let count = word(image, 16)?;
    let total = word(image, 20)? as usize;
    if !(2..=4096).contains(&count) || total > image.len().saturating_sub(32) {
        return Err(INVALID);
    }
    let mut commands = &image[32..32 + total];
    let mut version = false;
    let mut entry = false;
    for _ in 0..count {
        let kind = word(commands, 0)?;
        let len = word(commands, 4)? as usize;
        if len < 8 || !len.is_multiple_of(8) || len > commands.len() {
            return Err(INVALID);
        }
        let command = &commands[..len];
        if kind == BUILD {
            if version
                || len < 24
                || word(command, 8)? != MACOS
                || word(command, 12)? != MINIMUM
                || word(command, 20)? as usize != (len - 24) / 8
            {
                return Err(INVALID);
            }
            version = true;
        } else if kind == MAIN {
            if entry || len != 24 {
                return Err(INVALID);
            }
            let offset = u64::from_le_bytes(command[8..16].try_into().unwrap());
            if !offset.is_multiple_of(4)
                || !(32 + total as u64..=image.len() as u64 - 4).contains(&offset)
            {
                return Err(INVALID);
            }
            entry = true;
        }
        commands = &commands[len..];
    }
    if !version || !entry || !commands.is_empty() {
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
        check(&good).unwrap();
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
