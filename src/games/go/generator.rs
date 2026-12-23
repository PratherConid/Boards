//! Self-play uses the same rule defaults as an ordinary game. Container
//! choices select a template before its rows, turns or individual cells draw.
mod validate;

use super::{
    config::{Ko, Rules, Scoring, Turn},
    neural,
};
use crate::{
    ai::{
        generation::{Draw, GeneratedVec, Generator, Literal, Resolve},
        Contract, GameConfigMatcher, ModelRequest,
    },
    generated::{self, Board, Generate, Origin},
    graph::Graph,
    Id, Result,
};
use serde::Deserialize;
use serde_json::Value;
use std::convert::Infallible;

impl Literal for Ko {}
impl Literal for Scoring {}

pub(super) type Ids = GeneratedVec<Generator<u64>>;
type Limit = Generator<Option<u64>>;

pub(crate) struct ConfigGenerator {
    board: Board,
    rules: Generator<RuleGenerator>,
    shape: neural::Shape,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct RuleGenerator {
    pub seat_count: usize,
    pub stones: GeneratedVec<Generator<String>>,
    pub turns: GeneratedVec<Generator<TurnGenerator>>,
    pub stone_owners: GeneratedVec<Ids>,
    pub player_limits: GeneratedVec<GeneratedVec<Limit>>,
    pub global_limits: GeneratedVec<Limit>,
    pub setup: Ids,
    pub komi: GeneratedVec<Generator<f64>>,
    pub ko_rule: Generator<Ko>,
    #[serde(default)]
    pub score_rule: Generator<Scoring>,
    #[serde(default)]
    pub forced_pass_only: Generator<bool>,
    #[serde(default)]
    pub allow_suicide: Generator<bool>,
    #[serde(default)]
    pub max_plies: Limit,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct TurnGenerator {
    pub player: Generator<u64>,
    pub stones: Ids,
    #[serde(default)]
    pub protected: Ids,
    #[serde(default)]
    pub friendly: Ids,
}

impl Resolve for TurnGenerator {
    type Output = Turn;
    type Range = Infallible;

    fn resolve(&self, draw: &mut Draw<'_>) -> Turn {
        Turn {
            player: Id::new(draw.field("player", &self.player)),
            stones: draw.field("stones", &self.stones),
            protected: draw.field("protected", &self.protected),
            friendly: draw.field("friendly", &self.friendly),
        }
    }
}

impl Resolve for RuleGenerator {
    type Output = Rules;
    type Range = Infallible;

    fn resolve(&self, draw: &mut Draw<'_>) -> Rules {
        Rules {
            seat_count: self.seat_count,
            stones: draw.field("stones", &self.stones),
            turns: draw.field("turns", &self.turns),
            stone_owners: draw.field("stoneOwners", &self.stone_owners),
            player_limits: draw.field("playerLimits", &self.player_limits),
            global_limits: draw.field("globalLimits", &self.global_limits),
            setup: draw.field("setup", &self.setup),
            komi: draw.field("komi", &self.komi),
            ko_rule: draw.field("koRule", &self.ko_rule),
            score_rule: draw.field("scoreRule", &self.score_rule),
            forced_pass_only: draw.field("forcedPassOnly", &self.forced_pass_only),
            allow_suicide: draw.field("allowSuicide", &self.allow_suicide),
            max_plies: draw.field("maxPlies", &self.max_plies),
        }
    }
}

impl Generate for ConfigGenerator {
    type Game = super::Go;
    type Config = (Graph, super::Config);

    fn read(value: Value) -> Result<Self> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Source {
            board: Board,
            rules: Value,
        }

        let Source { board, rules } = serde_json::from_value(value).map_err(|e| e.to_string())?;
        let rules = Generator::read_with(rules, RuleGenerator::read)?;
        let vertices = match &board {
            Board::Graph(g) => Some(g.len()),
            Board::Cleg { .. } => None,
        };
        let shape = validate::shape(&rules, vertices)?;
        Ok(Self {
            board,
            rules,
            shape,
        })
    }

    fn draw(
        &self,
        [board_seed, _]: [u32; 2],
        draw: &mut Draw<'_>,
    ) -> Result<(Self::Config, Option<Origin>)> {
        let (board, origin) = self.board.draw(board_seed)?;
        let mut rules = draw.field("rules", &self.rules);
        if rules.setup.is_empty() {
            rules.setup.resize(board.len(), 0);
        }
        let cleg = origin.as_ref().map(|source| source.program.clone());
        let program = match &self.board {
            Board::Graph(_) => None,
            Board::Cleg { identity, .. } => Some(identity.clone()),
        };
        Ok((
            (
                board,
                super::Config {
                    rules,
                    cleg,
                    program,
                },
            ),
            origin,
        ))
    }

    fn build((board, config): Self::Config) -> Result<super::Go> {
        super::Go::on_board(board, config)
    }
}

impl ConfigGenerator {
    pub fn describe(&self, request: ModelRequest<'_>) -> Result<Contract> {
        if let Some(matcher) = request.matcher {
            let GameConfigMatcher::Go(m) = matcher else {
                return Err("Expected a Go gameConfigMatcher.".into());
            };
            m.covers(&self.board, &self.rules)?;
        }
        for rules in self.rules.alternatives() {
            for row in rules.komi.alternatives() {
                for (seat, komi) in row.iter().enumerate() {
                    if !komi.within(|n| neural::komi_channel(n).is_some()) {
                        return Err(format!(
                            "Generated komi[{seat}] exceeds the neural input range."
                        ));
                    }
                }
            }
        }
        // Only a fixed board can supply a missing bound. Description never
        // has access to a random stream.
        let vertices = match &self.board {
            Board::Graph(g) => Some(g.len()),
            Board::Cleg { program: p, .. }
                if p.seed.is_some()
                    && request.grid.is_none()
                    && !request.options.contains_key("nBound") =>
            {
                Some(generated::generate(p)?.0.len())
            }
            Board::Cleg { .. } => None,
        };
        neural::describe(self.shape, request, vertices)
    }
}
