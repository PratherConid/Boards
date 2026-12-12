use super::*;
use crate::graph::Grid;
pub const START: &str = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
pub(super) fn opening(grid: Grid, standard: bool) -> Result<String> {
    if standard {
        return Ok(START.into());
    }
    if grid.width < 8 {
        return Err("Provide a starting FEN for a board narrower than eight files.".into());
    }
    let left = (grid.width - 8) / 2;
    let right = grid.width - 8 - left;
    let pad = |n: usize| if n == 0 { String::new() } else { n.to_string() };
    let row = |s: &str| format!("{}{}{}", pad(left), s, pad(right));
    let mut rows = vec![row("rnbqkbnr"), row("pppppppp")];
    rows.extend(vec![grid.width.to_string(); grid.height - 4]);
    rows.extend([row("PPPPPPPP"), row("RNBQKBNR")]);
    Ok(format!("{} w - - 0 1", rows.join("/")))
}
pub(super) fn randomized(n: usize) -> String {
    let mut rank = [' '; 8];
    let empty = |r: &[char; 8]| (0..8).filter(|&i| r[i] == ' ').collect::<Vec<_>>();
    rank[n % 4 * 2 + 1] = 'B';
    rank[n / 4 % 4 * 2] = 'B';
    rank[empty(&rank)[n / 16 % 6]] = 'Q';
    let files = empty(&rank);
    let (i, j) = (0..5)
        .flat_map(|i| (i + 1..5).map(move |j| (i, j)))
        .nth(n / 96)
        .unwrap();
    rank[files[i]] = 'N';
    rank[files[j]] = 'N';
    let files = empty(&rank);
    for (&i, kind) in files.iter().zip(['R', 'K', 'R']) {
        rank[i] = kind
    }
    let rights = format!(
        "{}{}",
        (b'A' + files[2] as u8) as char,
        (b'A' + files[0] as u8) as char
    );
    let row: String = rank.iter().collect();
    format!(
        "{}/pppppppp/8/8/8/8/PPPPPPPP/{row} w {rights}{} - 0 1",
        row.to_ascii_lowercase(),
        rights.to_ascii_lowercase()
    )
}
pub(super) fn parse(
    fen: &str,
    grid: Grid,
    standard: bool,
    random: bool,
) -> Result<(Board, Vec<Castle>)> {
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
                let kind = " pnbrqk"
                    .find(c.to_ascii_lowercase())
                    .ok_or("FEN contains an unknown piece.")? as i8;
                cells.push(if c.is_ascii_uppercase() { kind } else { -kind });
            }
        }
        if cells.len() - start != width {
            return Err(format!("Every FEN rank must have {width} squares."));
        }
    }
    if [KING, -KING]
        .iter()
        .any(|king| cells.iter().filter(|&p| p == king).count() != 1)
    {
        return Err("Chess needs one king per side.".into());
    }
    if cells[..width]
        .iter()
        .chain(&cells[cells.len() - width..])
        .any(|p| p.abs() == PAWN)
    {
        return Err("Pawns on the last rank must be promoted.".into());
    }
    let side = match active {
        "w" => 1,
        "b" => -1,
        _ => return Err("Invalid side to move.".into()),
    };
    if !standard && rights != "-" {
        return Err("This board geometry has no castling.".into());
    }
    let castles = castling::read(&cells, rights, random)?;
    let rights = castles.iter().fold(0, |n, c| n | c.right);
    let ep = if target == "-" {
        None
    } else {
        let invalid = "Invalid en passant target.";
        if !target.is_ascii()
            || target.len() < 2
            || !target.as_bytes()[0].is_ascii_alphabetic()
            || target.as_bytes()[1] == b'0'
            || !target[1..].bytes().all(|b| b.is_ascii_digit())
        {
            return Err(invalid.into());
        }
        let file = (target.as_bytes()[0].to_ascii_lowercase() - b'a') as usize;
        let rank = target[1..].parse::<usize>().map_err(|_| invalid)?;
        if height < 5 || file >= width || rank != if side == 1 { height - 2 } else { 3 } {
            return Err(invalid.into());
        }
        let i = (rank - 1) * width + file;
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
            ep,
            half: counter(half, 0)?,
            full: counter(full, 1)?,
        },
        castles,
    ))
}
