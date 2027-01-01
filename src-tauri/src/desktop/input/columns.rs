//! Optional column representation for dense 2x frames. The original horizontal
//! endpoint count is the total length where adjacent columns disagree, with
//! transparent columns immediately outside the window. No raster is needed.
use super::{Rows, MAX_ENDPOINTS, MAX_PHYSICAL_WORDS, MAX_SPAN};

fn changed(mut a: &[u16], mut b: &[u16]) -> usize {
    let (mut length, mut previous) = (0, 0);
    while let Some(&next) = a.first().into_iter().chain(b.first()).min() {
        // Both columns started with even endpoint counts. Odd remaining
        // parity means exactly one column covers this interval.
        if !(a.len() + b.len()).is_multiple_of(2) {
            length += usize::from(next - previous);
        }
        if a.first() == Some(&next) {
            a = &a[1..];
        }
        if b.first() == Some(&next) {
            b = &b[1..];
        }
        previous = next;
    }
    length
}

// Pair order and the combined wire budget are checked by the caller.
pub(super) fn valid(columns: &Rows, height: u16) -> bool {
    let width = columns.len();
    if width == 0
        || width > usize::from(MAX_SPAN)
        || !width.is_multiple_of(2)
        || height == 0
        || height > MAX_SPAN
        || !height.is_multiple_of(2)
        || width * usize::from(height) > MAX_ENDPOINTS
    {
        return false;
    }
    let mut previous: &[u16] = &[];
    let mut expanded = 0;
    for column in columns {
        if column.last().is_some_and(|&y| y > height)
            || column.windows(2).any(|pair| pair[0] >= pair[1])
        {
            return false;
        }
        expanded += changed(previous, column);
        previous = column;
    }
    expanded += changed(previous, &[]);
    expanded > MAX_PHYSICAL_WORDS && expanded <= MAX_ENDPOINTS
}

#[cfg(test)]
mod tests {
    use super::super::{valid, valid_scale, Rows, MAX_SPAN};

    fn accepted(rows: &Rows, height: u16) -> bool {
        valid(rows) && valid_scale(rows, Some(2), true, None, Some(height))
    }

    #[test]
    fn dense_columns_require_valid_dimensions_coordinates_and_x11_permission() {
        let stripes = |width: usize, height| -> Rows {
            (0..width / 2)
                .flat_map(|_| [vec![], vec![0, height]])
                .collect()
        };
        let mut rows = stripes(256, 256);
        assert!(accepted(&rows, 256));
        assert!(!valid_scale(&rows, None, true, None, Some(256)));
        assert!(!valid_scale(&rows, Some(1), true, None, Some(256)));
        assert!(!valid_scale(&rows, Some(2), false, None, Some(256)));
        assert!(!valid_scale(
            &rows,
            Some(2),
            true,
            Some(&[1; 256]),
            Some(256)
        ));
        for h in [0, 254, 257, MAX_SPAN + 2] {
            assert!(!accepted(&rows, h));
        }
        for bad in [
            vec![1],
            vec![0, 0],
            vec![0, 3, 3, 7],
            vec![0, 5, 4, 9],
            vec![1, 257],
        ] {
            rows[1] = bad;
            assert!(!accepted(&rows, 256));
        }
        rows[1] = vec![0, 256];
        rows.push(vec![]);
        assert!(!accepted(&rows, 256));
        assert!(!accepted(&vec![], 256));
        assert!(!accepted(&stripes(250, 260), 260)); // exactly 65,000 horizontal endpoints
        assert!(accepted(&stripes(252, 260), 260));
        assert!(accepted(&stripes(64, MAX_SPAN), MAX_SPAN));
        assert!(!accepted(&stripes(66, MAX_SPAN), MAX_SPAN));
        assert!(!accepted(&stripes(1024, 128), 1026)); // mostly empty, area still capped
        assert!(accepted(&stripes(usize::from(MAX_SPAN), 64), 64));
        assert!(!accepted(&stripes(usize::from(MAX_SPAN) + 2, 4), 4));
    }

    #[test]
    fn column_wire_budget_counts_every_vector_and_the_height() {
        let mut cols: Rows = (0..512)
            .map(|x| (0..126).map(|n| 2 * n + 2 * (x % 2)).collect())
            .collect();
        // 64,486 endpoints, 512 columns, one scalar. One more interval exceeds the cap.
        cols[0].truncate(100);
        assert!(accepted(&cols, 1024));
        cols[0].extend([200, 202]);
        assert!(!accepted(&cols, 1024));
    }

    #[test]
    fn adjacent_differences_preserve_gaps_and_common_boundaries() {
        assert_eq!(super::changed(&[0, 4, 6, 9], &[3, 4, 6, 8]), 4);
        assert_eq!(super::changed(&[0, 4], &[4, 8]), 8);
        assert_eq!(super::changed(&[1, 2, 3, 4], &[1, 2, 3, 4]), 0);
    }
}
