mod ordinary;

use super::{castling::Castling, *};
use crate::graph::{Graph, Grid};

pub(super) const BACK_RANK: [i8; 8] = [ROOK, KNIGHT, BISHOP, QUEEN, KING, BISHOP, KNIGHT, ROOK];
pub(super) const PIECES: &str = " PNBRQK";

pub(super) fn symbol(piece: i8) -> char {
    let letter = PIECES.as_bytes()[piece.unsigned_abs() as usize] as char;
    if piece < 0 {
        letter.to_ascii_lowercase()
    } else {
        letter
    }
}

pub(super) struct Opening {
    pub board: Board,
    pub castles: Vec<Castle>,
    pub text: String,
}

impl Opening {
    pub fn chess960(grid: Grid, fen: Option<String>, number: Option<usize>) -> Result<Self> {
        let text = match (fen, number) {
            (Some(_), Some(_)) => return Err("Choose a Chess960 position number or FEN.".into()),
            (Some(text), None) => text,
            (None, n) => {
                let n = n.unwrap_or(518);
                if n >= 960 {
                    return Err("Chess960 position numbers range from 0 to 959.".into());
                }
                randomized(n)
            }
        };
        Self::from_fen(grid, Castling::Chess960, text)
    }

    pub fn grid(
        grid: Grid,
        graph: &Graph,
        method: Castling,
        fen: Option<String>,
        seed: Option<u32>,
    ) -> Result<Self> {
        let text = match (fen, seed) {
            (Some(_), Some(_)) => return Err("Choose a custom or randomized position.".into()),
            (Some(text), None) => text,
            (None, None) => {
                let rights = if method == Castling::Standard { "KQkq" } else { "-" };
                fen::opening(grid, &Self::ordinary(graph)?, rights)
            }
            (None, Some(_)) if grid.width < 4 || grid.height < 4 => return Err(
                "Randomized Chess needs at least 4 files and 4 ranks. Choose Custom or a larger board."
                    .into(),
            ),
            (None, Some(seed)) => fen::opening(grid, &shuffled(grid, seed), "-"),
        };
        Self::from_fen(grid, method, text)
    }

    fn from_fen(grid: Grid, method: Castling, text: String) -> Result<Self> {
        let fen = text.trim().to_owned();
        let (board, castles) = fen::parse(&fen, grid, method)?;
        Ok(Self {
            board,
            castles,
            text: fen,
        })
    }
}

fn shuffled(grid: Grid, seed: u32) -> Vec<i8> {
    let mut back = match grid.width {
        4 => vec![ROOK, QUEEN, KING, ROOK],
        5 => vec![ROOK, BISHOP, QUEEN, KING, ROOK],
        6 => vec![ROOK, BISHOP, QUEEN, KING, BISHOP, ROOK],
        7 => vec![ROOK, KNIGHT, BISHOP, QUEEN, KING, KNIGHT, ROOK],
        _ => BACK_RANK.to_vec(),
    };
    Sampler(seed as u64).shuffle(&mut back);
    let start = (grid.width - back.len()) / 2;
    let mut cells = vec![0; grid.len()];
    for (i, piece) in back.into_iter().enumerate() {
        let white = start + i;
        let black = white + grid.len() - grid.width;
        cells[white] = piece;
        cells[white + grid.width] = PAWN;
        cells[black] = -piece;
        cells[black - grid.width] = -PAWN;
    }
    cells
}

fn randomized(n: usize) -> String {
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
