mod ordinary;
mod ranks;
mod xiangqi;

use super::{castling::Castling, *};
use crate::graph::{Graph, Grid};

const BACK_RANK: [i8; 8] = [ROOK, KNIGHT, BISHOP, QUEEN, KING, BISHOP, KNIGHT, ROOK];
pub(super) struct Opening {
    pub board: Board,
    pub castles: Vec<Castle>,
    pub source: Source,
}

/// Consumed at setup. Records always contain the resulting position.
pub(super) enum Generation {
    Chess(Option<u32>),
    Xiangqi,
}

pub(super) enum Source {
    Fixed(String),
    Shuffled(ordinary::BackRanks, u32),
    Xiangqi([[usize; 9]; 2]),
}

impl Source {
    // Only the side that just moved must be safe. The side to move may already
    // be checkmated, in which case initial() records the result at ply zero.
    pub fn resolve(self, game: &mut Chess) -> Result<String> {
        let mut work = game.start.budget();
        match self {
            Self::Fixed(_) | Self::Xiangqi(_) => {
                if game.check(&game.start, -game.start.side, &mut work)? {
                    return Err("The side that just moved cannot be in check.".into());
                }
                if let Self::Fixed(text) = self {
                    return Ok(text);
                }
            }
            Self::Shuffled(ranks, seed) => {
                let mut rng = Sampler(seed.into());
                for _ in 0..64 {
                    ranks.shuffle(&mut game.start.cells, &mut rng);
                    if !game.check(&game.start, -game.start.side, &mut work)? {
                        return Ok(Self::format(game));
                    }
                }
                return Err("Could not shuffle the pieces without leaving Black in check. Randomize again or choose Custom.".into());
            }
        }
        Ok(Self::format(game))
    }

    fn format(game: &Chess) -> String {
        match game.geo {
            Geometry::Rectangle(grid) | Geometry::Cylinder(grid) => {
                fen::opening(grid, &game.start.cells, "-", &game.pieces)
            }
            _ => labeled::format_position(
                &game.info.board,
                game.start.side,
                &game.start.cells,
                &game.pieces,
            ),
        }
    }
}

impl Opening {
    pub fn chess960(
        grid: Grid,
        fen: Option<String>,
        number: Option<usize>,
        pieces: &Pieces,
    ) -> Result<Self> {
        let text = match (fen, number) {
            (Some(_), Some(_)) => return Err("Choose a Chess960 position number or FEN.".into()),
            (Some(text), None) => text,
            (None, n) => {
                let n = n.unwrap_or(518);
                if n >= 960 {
                    return Err("Chess960 position numbers range from 0 to 959.".into());
                }
                chess960_fen(n)
            }
        };
        Self::from_fen(grid, Castling::Chess960, text, pieces)
    }

    pub fn grid(
        grid: Grid,
        graph: &Graph,
        method: Castling,
        fen: Option<String>,
        generation: Generation,
        pieces: &Pieces,
    ) -> Result<Self> {
        match (fen, generation) {
            (Some(text), Generation::Chess(None)) => Self::from_fen(grid, method, text, pieces),
            (Some(_), _) => Err("Choose a custom or generated position.".into()),
            (None, generation) => Self::generated(graph, Some((grid, method)), generation, pieces),
        }
    }

    pub(super) fn generated(
        graph: &Graph,
        grid: Option<(Grid, Castling)>,
        generation: Generation,
        pieces: &Pieces,
    ) -> Result<Self> {
        let Generation::Chess(seed) = generation else {
            return Self::xiangqi(graph);
        };
        let ordinary::Formation { cells, ranks } = ordinary::Formation::new(graph)?;
        // Unrestricted shuffles have no castling rights, even on the standard board.
        if let Some(seed) = seed {
            return Ok(Self::from_cells(1, cells, Source::Shuffled(ranks, seed)));
        }
        match grid {
            Some((grid, method)) => {
                let rights = if method == Castling::Standard {
                    "KQkq"
                } else {
                    "-"
                };
                Self::from_fen(
                    grid,
                    method,
                    fen::opening(grid, &cells, rights, pieces),
                    pieces,
                )
            }
            None => Ok(Self::from_labeled(graph, 1, cells, pieces)),
        }
    }

    pub(super) fn from_cells(side: i8, cells: Vec<i8>, source: Source) -> Self {
        Self {
            board: Board {
                cells,
                side,
                rights: 0,
                ep: None,
                half: 0,
                full: 1,
            },
            castles: vec![],
            source,
        }
    }

    fn from_fen(grid: Grid, method: Castling, text: String, pieces: &Pieces) -> Result<Self> {
        let fen = text.trim().to_owned();
        let (board, castles) = fen::parse(&fen, grid, method, pieces)?;
        Ok(Self {
            board,
            castles,
            source: Source::Fixed(fen),
        })
    }
}

fn chess960_fen(n: usize) -> String {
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
