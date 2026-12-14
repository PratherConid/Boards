use super::*;
use crate::graph::Grid;
use castling::Castling;

pub(super) fn opening(grid: Grid, cells: &[i8], rights: &str) -> String {
    let mut text = String::new();
    for rank in cells.chunks_exact(grid.width).rev() {
        if !text.is_empty() {
            text.push('/');
        }
        let mut empty = 0;
        for &piece in rank {
            if piece == 0 {
                empty += 1;
                continue;
            }
            if empty != 0 {
                text.push_str(&empty.to_string());
                empty = 0;
            }
            text.push(opening::symbol(piece));
        }
        if empty != 0 {
            text.push_str(&empty.to_string());
        }
    }
    format!("{text} w {rights} - 0 1")
}

pub(super) fn parse(fen: &str, grid: Grid, method: Castling) -> Result<(Board, Vec<Castle>)> {
    let Grid { width, height } = grid;
    let fields = fen.split_whitespace().collect::<Vec<_>>();
    let [layout, active, rights, target, half, full] = fields[..] else {
        return Err("A FEN position needs all six fields.".into());
    };
    if layout.split('/').count() != height {
        return Err(format!("FEN must contain {height} ranks."));
    }
    let mut cells = vec![];
    for rank in layout.rsplit('/') {
        let start = cells.len();
        let mut chars = rank.chars().peekable();
        while let Some(c) = chars.next() {
            if c.is_ascii_digit() {
                let mut n = c as usize - '0' as usize;
                if n == 0 {
                    return Err("Invalid FEN empty-square count.".into());
                }
                while let Some(c) = chars.next_if(|c| c.is_ascii_digit()) {
                    n = n * 10 + (c as usize - '0' as usize);
                    if n > width {
                        return Err("Invalid FEN empty-square count.".into());
                    }
                }
                cells.resize(cells.len() + n, 0);
            } else {
                let kind = opening::PIECES
                    .find(c.to_ascii_uppercase())
                    .ok_or("FEN contains an unknown piece.")? as i8;
                cells.push(if c.is_ascii_uppercase() { kind } else { -kind });
            }
        }
        if cells.len() - start != width {
            return Err(format!("Every FEN rank must have {width} squares."));
        }
    }
    Board::validate_kings(&cells)?;
    // On wider boards a pawn can start beside a rook on its own back rank.
    let first = &cells[..width];
    let last = &cells[cells.len() - width..];
    if first.contains(&-PAWN)
        || last.contains(&PAWN)
        || (method != Castling::Disabled && (first.contains(&PAWN) || last.contains(&-PAWN)))
    {
        return Err("Pawns on the last rank must be promoted.".into());
    }
    let side = match active {
        "w" => 1,
        "b" => -1,
        _ => return Err("Invalid side to move.".into()),
    };
    let castles = castling::read(&cells, rights, method)?;
    let rights = castles.iter().fold(0, |n, c| n | c.right);
    let ep = if target == "-" {
        None
    } else {
        let invalid = "Invalid en passant target.";
        if height < 5 {
            return Err(invalid.into());
        }
        // Use the same file names as the board, including aa, ab, ... on wide grids.
        let y = if side == 1 { height - 3 } else { 2 };
        let file = (0..width)
            .find(|&x| crate::graph::label(x, y).eq_ignore_ascii_case(target))
            .ok_or(invalid)?;
        let i = y * width + file;
        if cells[i] != 0
            || cells[grid.step(i, (0, -side as i32)).unwrap()] != -side * PAWN
            || cells[grid.step(i, (0, side as i32)).unwrap()] != 0
        {
            return Err(invalid.into());
        }
        Some(i)
    };
    let counter = |s: &str, min: u64| {
        s.parse::<u64>()
            .ok()
            .filter(|&n| n >= min && n <= 9007199254740991 && !s.starts_with('+'))
            .ok_or("Invalid move counters.")
    };
    Ok((
        Board {
            cells,
            side,
            rights,
            ep: ep.map(Id::from),
            half: counter(half, 0)?,
            full: counter(full, 1)?,
        },
        castles,
    ))
}
