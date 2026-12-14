use super::{geometry::Hexagon, *};

pub(super) fn shuffled(hex: &Hexagon, pawn_homes: &[i8], seed: u32) -> Vec<i8> {
    let mut cells = pawn_homes
        .iter()
        .map(|&side| side * PAWN)
        .collect::<Vec<_>>();
    let r = hex.radius();
    // Keep Gliński's central formation. Shorter boards lose the outer files
    // and shorten the bishop column to leave the pawn line unobstructed.
    let mut slots = if r == 2 {
        // A queen on this short diagonal would already attack the opposing king.
        vec![(1, 1, KING), (-1, 1, ROOK), (0, 1, KNIGHT)]
    } else {
        vec![(1, 1, KING), (-1, 1, QUEEN), (0, 1, BISHOP), (0, 2, BISHOP)]
    };
    if r >= 4 {
        slots.push((0, 3, BISHOP));
        let file = if r == 4 { 2 } else { 3 };
        slots.extend([(-file, 1, ROOK), (file, 1, ROOK)]);
    }
    if r >= 5 {
        slots.extend([(-2, 1, KNIGHT), (2, 1, KNIGHT)]);
    }
    let mut pieces: Vec<_> = slots.iter().map(|s| s.2).collect();
    Sampler(seed as u64).shuffle(&mut pieces);
    for ((q, rank, _), piece) in slots.into_iter().zip(pieces) {
        let [white, black] = hex.mirrored_pair(q, rank);
        cells[white] = piece;
        cells[black] = -piece;
    }
    cells
}
