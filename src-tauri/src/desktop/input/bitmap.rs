//! Last 2x representation after neither orientation fits. Decode directly
//! into ordinary physical rows so X11 needs no other writer or resource type.
use super::{Rows, MAX_PHYSICAL_WORDS, MAX_SPAN};

// A pixel is a boundary when it differs from the pixel to its left. Carry
// that one bit across words, then close spans reaching the right edge.
fn spans(words: &[u16], width: u16, remaining: &mut usize) -> Option<Vec<u16>> {
    let mut row = Vec::new();
    let mut carry = 0;
    for (i, &word) in words.iter().enumerate() {
        let mut changes = word ^ (word << 1) ^ carry;
        carry = word >> 15;
        *remaining = remaining.checked_sub(changes.count_ones() as usize)?;
        while changes != 0 {
            row.push((i * 16 + changes.trailing_zeros() as usize) as u16);
            changes &= changes - 1;
        }
    }
    if carry != 0 {
        *remaining = remaining.checked_sub(1)?;
        row.push(width);
    }
    Some(row)
}

pub(super) fn decode(encoded: &Rows, width: u16) -> Option<Rows> {
    let height = encoded.len();
    let stride = usize::from(width).div_ceil(16);
    if width == 0
        || width > MAX_SPAN
        || !width.is_multiple_of(2)
        || height == 0
        || height > usize::from(MAX_SPAN)
        || !height.is_multiple_of(2)
        || height * (stride + 1) + 1 > MAX_PHYSICAL_WORDS
    {
        return None;
    }
    let mut rows = Vec::with_capacity(height);
    let mut remaining = MAX_PHYSICAL_WORDS * 2;
    let mut runs = 0;
    let mut columns = usize::from(width) + 1;
    let last_bits = width % 16;
    for (y, words) in encoded.iter().enumerate() {
        if words.len() != stride || (last_bits != 0 && words[stride - 1] >> last_bits != 0) {
            return None;
        }
        let row = spans(words, width, &mut remaining)?;
        // Count the other two encodings without allocating their payloads.
        if y == 0 || words != &encoded[y - 1] {
            runs += row.len() + 1;
            for (i, &word) in words.iter().enumerate() {
                let above = if y == 0 { 0 } else { encoded[y - 1][i] };
                columns += (word ^ above).count_ones() as usize;
            }
        }
        rows.push(row);
    }
    for word in encoded.last()? {
        columns += word.count_ones() as usize;
    }
    (remaining < MAX_PHYSICAL_WORDS && runs > MAX_PHYSICAL_WORDS && columns > MAX_PHYSICAL_WORDS)
        .then_some(rows)
}

#[cfg(test)]
mod tests {
    use super::super::{physical_rows, valid};
    use super::*;

    fn checker(width: u16, height: usize) -> Rows {
        (0..height)
            .map(|y| {
                let mut row =
                    vec![if y % 2 == 0 { 0x5555 } else { 0xaaaa }; usize::from(width).div_ceil(16)];
                if !width.is_multiple_of(16) {
                    *row.last_mut().unwrap() &= (1 << (width % 16)) - 1;
                }
                row
            })
            .collect()
    }

    #[test]
    fn expands_boundaries_across_words_and_rejects_dirty_padding() {
        let mut left = 6;
        assert_eq!(
            spans(&[0x8001, 0xffff, 3], 38, &mut left).unwrap(),
            [0, 1, 15, 34]
        );
        assert_eq!(spans(&[0xffff], 16, &mut left).unwrap(), [0, 16]);
        assert_eq!(left, 0);
        assert!(spans(&[0x8000], 16, &mut left).is_none());
        let mut words = checker(250, 520);
        let rows = decode(&words, 250).unwrap();
        assert!(valid(&rows));
        assert_eq!(rows.iter().map(Vec::len).sum::<usize>(), 130_000);
        assert_eq!(rows[0], (0..250).collect::<Vec<_>>());
        assert_eq!(rows[1], (1..251).collect::<Vec<_>>());
        *words[1].last_mut().unwrap() |= 1 << 10;
        assert!(decode(&words, 250).is_none());
        words[1].pop();
        assert!(decode(&words, 250).is_none());
    }

    #[test]
    fn checks_bitmap_dimensions_wire_size_and_both_limits_before_publication() {
        for (w, h) in [
            (250, 260),
            (250, 522),
            (251, 520),
            (250, 519),
            (MAX_SPAN + 2, 4),
            (4, usize::from(MAX_SPAN) + 2),
        ] {
            assert!(decode(&checker(w, h), w).is_none());
        }
        assert!(decode(&vec![vec![]; 2], 0).is_none());
        assert!(decode(&vec![], 2).is_none());
        assert!(decode(&checker(4, MAX_SPAN.into()), 4).is_some());
        assert!(decode(&checker(MAX_SPAN, 4), MAX_SPAN).is_some());
        let mut rows = checker(66, 1_000);
        for row in &mut rows {
            row.resize(63, 0);
        }
        assert!(decode(&rows, 1008).is_some());
        for row in &mut rows {
            row.push(0);
        }
        assert!(decode(&rows, 1010).is_none()); // 64,000 words + 1,000 rows + width
    }

    #[test]
    fn rejects_simpler_encodings_mixed_metadata_and_unsupported_windows() {
        let mut easy = vec![vec![0x5555; 16]; 256];
        assert!(decode(&easy, 256).is_none());
        for row in easy.iter_mut().step_by(2) {
            row[0] ^= 1;
        }
        assert!(decode(&easy, 256).is_none()); // one changing pixel fits in columns
        let encoded = checker(256, 256);
        let accept = |scale, supported, counts, height| {
            physical_rows(encoded.clone(), scale, supported, counts, height, Some(256)).is_some()
        };
        assert!(accept(Some(2), true, None, None));
        assert!(!accept(None, true, None, None));
        assert!(!accept(Some(1), true, None, None));
        assert!(!accept(Some(2), false, None, None));
        assert!(!accept(Some(2), true, Some(&[]), None));
        assert!(!accept(Some(2), true, None, Some(256)));
    }
}
