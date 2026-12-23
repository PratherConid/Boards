use super::{
    geometry::{BoardRequest, LayoutKind},
    pieces::CustomPiece,
    setup::{Request, Start},
    DrawLimits,
};
use crate::{
    ai::generation::{Draw, GeneratedVec, Generator, Literal, Resolve},
    generated::{fields, Board, Dimensions, Fields, Origin},
    graph::{Graph, Grid},
    Result,
};

impl Literal for LayoutKind {}

fields! {
    pub(crate) struct Rules => Values {
        variant: Generator<LayoutKind> => "variant",
        dimensions: Generator<Dimensions> => "dimensions",
        size: Generator<u64> => "size",
        fen: Generator<String> => "fen",
        position: Generator<String> => "position",
        number: Generator<u64> => "number",
        seed: Generator<u64> => "seed",
        randomized: Generator<bool> => "randomized",
        opening: Generator<String> => "opening",
        palace_centers: GeneratedVec<Generator<String>> => "palaceCenters",
        custom_pieces: GeneratedVec<Generator<Piece>> => "customPieces",
        base_definitions: Generator<String> => "baseDefinitions",
        draw_limits: Generator<Limits> => "drawLimits",
        check_attack_on_king: Generator<bool> => "checkAttackOnKing",
    }
}

fields! {
    struct Limits => DrawnLimits {
        claim: Generator<u64> => "claim",
        automatic: Generator<u64> => "automatic",
    }
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Piece {
    name: Generator<String>,
    symbol: Generator<char>,
    program: Generator<String>,
}

impl Resolve for Piece {
    type Output = CustomPiece;
    type Range = std::convert::Infallible;
    fn resolve(&self, draw: &mut Draw<'_>) -> CustomPiece {
        CustomPiece {
            name: draw.field("name", &self.name),
            symbol: draw.field("symbol", &self.symbol),
            program: draw.field("program", &self.program),
        }
    }
}

impl Fields for Rules {
    type Game = super::Chess;

    fn on_cleg(fields: &mut Values, _: &Graph, origin: &mut Origin, seed: u32) -> Result<()> {
        if fields.randomized == Some(true) {
            fields.seed = Some(u64::from(seed));
            origin.opening_seed = Some(seed);
        }
        Ok(())
    }

    fn build(fields: Values, board: Option<Graph>) -> Result<Self::Game> {
        let board = board_request(board, fields.variant, fields.dimensions, fields.size)?;
        let start = Start {
            fen: fields.fen,
            position: fields.position,
            number: fields.number.map(|n| n as usize),
            seed: fields.seed.map(|s| s as u32),
        };
        let mut draw_limits = DrawLimits::default();
        if let Some(limits) = fields.draw_limits {
            draw_limits.claim = limits.claim.unwrap_or(draw_limits.claim);
            draw_limits.automatic = limits.automatic.unwrap_or(draw_limits.automatic);
        }
        Self::Game::from_request(Request {
            board,
            start,
            opening: fields.opening,
            palace_centers: fields
                .palace_centers
                .map(|c| {
                    c.try_into()
                        .map_err(|_| "Provide two vertex labels for the palace centers.")
                })
                .transpose()?,
            custom_pieces: fields.custom_pieces.unwrap_or_default(),
            base_definitions: fields.base_definitions.unwrap_or_default(),
            draw_limits,
            check_attack_on_king: fields
                .check_attack_on_king
                .unwrap_or_else(super::setup::check_king),
        })
    }

    fn validate(&self, board: Option<&Board>) -> Result<()> {
        layout(
            board,
            self.variant.as_ref(),
            self.dimensions.as_ref(),
            self.size.as_ref(),
            LayoutKind::Standard,
        )?;
        shuffle(
            board,
            self.seed.as_ref(),
            self.randomized.as_ref(),
            self.position.is_some() || self.fen.is_some() || self.opening.is_some(),
        )?;
        if self.number.as_ref().is_some_and(|x| x.bounds().1 >= 960) {
            return Err("Chess960 position numbers range from 0 to 959.".into());
        }
        if self
            .opening
            .as_ref()
            .is_some_and(|g| g.alternatives().iter().any(|x| x != "xiangqi"))
        {
            return Err("Unknown Chess opening.".into());
        }
        if self
            .palace_centers
            .as_ref()
            .is_some_and(|g| g.alternatives().iter().any(|x| x.len() != 2))
        {
            return Err("Provide two vertex labels for the palace centers.".into());
        }
        if let Some(limits) = &self.draw_limits {
            for pair in limits.alternatives() {
                if pair
                    .claim
                    .iter()
                    .chain(&pair.automatic)
                    .any(|x| !x.within(DrawLimits::valid))
                {
                    return Err(
                        "Chess draw limits must be positive whole numbers of moves per player."
                            .into(),
                    );
                }
            }
        }
        Ok(())
    }
}

/// Chess and Amazons accept the same concrete layouts.
pub(crate) fn board_request(
    board: Option<Graph>,
    variant: Option<LayoutKind>,
    dimensions: Option<Grid>,
    size: Option<u64>,
) -> Result<BoardRequest> {
    Ok(BoardRequest {
        variant: if board.is_some() {
            Some(LayoutKind::Graph)
        } else {
            variant
        },
        dimensions,
        size: size
            .map(usize::try_from)
            .transpose()
            .map_err(|_| "Invalid hexagon size.")?,
        board,
    })
}

pub(crate) fn layout(
    board: Option<&Board>,
    variant: Option<&Generator<LayoutKind>>,
    dimensions: Option<&Generator<Dimensions>>,
    size: Option<&Generator<u64>>,
    default: LayoutKind,
) -> Result<()> {
    use LayoutKind::*;
    if matches!(board, Some(Board::Cleg { .. })) {
        return if variant.is_none() && dimensions.is_none() && size.is_none() {
            Ok(())
        } else {
            Err("Generated boards supply their own graph layout.".into())
        };
    }
    let kinds = variant.map_or(std::slice::from_ref(&default), Generator::alternatives);
    for &kind in kinds {
        match (kind, board, dimensions, size) {
            (Standard | Chess960, None, None, None) if default == Standard => {}
            (Rectangular | Cylinder, None, Some(dims), None) => {
                for d in dims.alternatives() {
                    d.check(if kind == Cylinder { 3 } else { 2 }, 2)?;
                }
            }
            (Rectangular, None, None, None) if variant.is_none() => {}
            (Hexagonal, None, None, Some(n)) if n.bounds().0 >= 2 => {}
            (Graph, Some(_), None, None) => {}
            _ => return Err("The board fields must fit every selected layout.".into()),
        }
    }
    Ok(())
}

pub(crate) fn shuffle(
    board: Option<&Board>,
    seed: Option<&Generator<u64>>,
    randomized: Option<&Generator<bool>>,
    has_opening: bool,
) -> Result<()> {
    if seed.is_some_and(|v| v.bounds().1 > u32::MAX as u64) {
        return Err("An opening seed must fit in 32 bits.".into());
    }
    if randomized.is_some() && !matches!(board, Some(Board::Cleg { .. })) {
        return Err(
            "Use randomized with a Cleg board, or supply a seed for a fixed layout.".into(),
        );
    }
    let random = randomized.is_some_and(|g| g.alternatives().contains(&true));
    if (random && seed.is_some()) || (has_opening && (random || seed.is_some())) {
        return Err("Choose a single opening generator.".into());
    }
    Ok(())
}
