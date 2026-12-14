//! The same opening is used on tiled boards and arbitrary embedded graphs.
use super::{seat, Graph, Opening, Result, BACK_RANK, PAWN};

impl Opening {
    pub fn ordinary(graph: &Graph) -> Result<Vec<i8>> {
        let count = BACK_RANK.len();
        let n = graph.len();
        if n < 2 * count {
            return Err(format!(
                "Ordinary Chess needs at least {} vertices for the two armies. This board has {n}. Choose Custom or a larger board.",
                2 * count
            ));
        }

        let rank = |i: usize| graph.vertices[i].position.get(1).copied().unwrap_or(0.0);
        // When x1 ties, the full position compares the remaining coordinates (x0, x2, ...).
        // The stable sort preserves vertex order for identical coordinates.
        let key = |i: usize| (rank(i), &graph.vertices[i].position);
        let mut ranked: Vec<_> = (0..n).collect();
        ranked.sort_by(|&a, &b| key(a).partial_cmp(&key(b)).unwrap());
        let low = rank(ranked[count - 1]);
        let high = rank(ranked[n - count]);
        let white = &ranked[..ranked.partition_point(|&i| rank(i) <= low)];
        let black = &ranked[ranked.partition_point(|&i| rank(i) < high)..];

        let mut cells = vec![0; n];
        let mut touches = vec![[false; 2]; n];
        for (side, band) in [(1, white), (-1, black)] {
            // For Black, reading both the vertices and the pieces backwards
            // cancels out except that an odd spare vertex falls at the low end.
            let spare = band.len() - count;
            let start = if side > 0 {
                spare / 2
            } else {
                spare.div_ceil(2)
            };
            for (&id, piece) in band[start..start + count].iter().zip(BACK_RANK) {
                if cells[id] != 0 {
                    return Err(
                        "The two ordinary armies overlap. Choose Custom or a different board."
                            .into(),
                    );
                }
                cells[id] = side * piece;
                for &neighbor in &graph.neighbors[id] {
                    touches[neighbor][seat(side)] = true;
                }
            }
        }
        // Only the original pieces contribute neighbors. Pawns never spread.
        for (cell, adjacent) in cells.iter_mut().zip(touches) {
            if *cell == 0 {
                *cell = match adjacent {
                    [true, false] => PAWN,
                    [false, true] => -PAWN,
                    _ => 0,
                };
            }
        }
        Ok(cells)
    }
}
