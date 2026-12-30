//! Self-play uses the same rule defaults as an ordinary game. Container
//! choices select a template before its rows, turns or individual cells draw.
mod bounds;
mod validate;
use bounds::MoveBounds;

use super::{
    config::{Counts, Ko, Rules, Turn},
    neural,
    scoring::{Scoring, ScoringMethod, ScoringSpec},
};
use crate::{
    ai::{
        generation::{Draw, GeneratedVec, Generator, Literal, Resolve},
        Contract, GameConfigMatcher, ModelRequest,
    },
    generated::{Board, ClegBoard, Generate, Origin},
    graph::Graph,
    Id, Result,
};
use serde::Deserialize;
use serde_json::Value;
use std::convert::Infallible;

impl Literal for Ko {}
impl Literal for ScoringMethod {}

pub(super) type Ids = GeneratedVec<Generator<u64>>;
pub(super) type Points = GeneratedVec<Generator<f64>>;
type Limit = Generator<Option<u64>>;

pub(crate) struct ConfigGenerator {
    board: ClegBoard,
    rules: Generator<RuleGenerator>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct RuleGenerator {
    #[serde(flatten)]
    pub counts: Counts,
    pub stones: GeneratedVec<Generator<String>>,
    pub turns: GeneratedVec<Generator<TurnGenerator>>,
    pub scoring: Generator<ScoringGenerator>,
    pub player_limits: GeneratedVec<GeneratedVec<Limit>>,
    pub global_limits: GeneratedVec<Limit>,
    pub setup: Ids,
    pub komi: Points,
    pub ko_rule: Generator<Ko>,
    #[serde(default)]
    pub forced_pass_only: Generator<bool>,
    #[serde(default)]
    pub allow_suicide: Generator<bool>,
    #[serde(default)]
    pub move_bounds: Generator<MoveBounds>,
}

pub(super) type ScoringGenerator = ScoringSpec<
    Generator<ScoringMethod>,
    GeneratedVec<GeneratedVec<Generator<bool>>>,
    GeneratedVec<Generator<ColorScoringGenerator>>,
>;

impl Resolve for ScoringGenerator {
    type Output = Vec<Scoring>;
    type Range = Infallible;

    fn resolve(&self, draw: &mut Draw<'_>) -> Vec<Scoring> {
        match self {
            Self::Preset { method, owners } => draw
                .field("method", method)
                .table(&draw.field("owners", owners)),
            Self::Custom { colors } => draw.field("colors", colors),
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct ColorScoringGenerator {
    pub territory: Points,
    pub stones: Points,
    pub captures: GeneratedVec<Points>,
}

impl Resolve for ColorScoringGenerator {
    type Output = Scoring;
    type Range = Infallible;

    fn resolve(&self, draw: &mut Draw<'_>) -> Scoring {
        Scoring {
            territory: draw.field("territory", &self.territory),
            stones: draw.field("stones", &self.stones),
            captures: draw.field("captures", &self.captures),
        }
    }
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
    type Output = (Rules, Option<f64>);
    type Range = Infallible;

    fn resolve(&self, draw: &mut Draw<'_>) -> Self::Output {
        let (max_plies, per_node) = draw.field("moveBounds", &self.move_bounds);
        let rules = Rules {
            counts: self.counts,
            stones: draw.field("stones", &self.stones),
            turns: draw.field("turns", &self.turns),
            scoring: draw.field("scoring", &self.scoring),
            player_limits: draw.field("playerLimits", &self.player_limits),
            global_limits: draw.field("globalLimits", &self.global_limits),
            setup: draw.field("setup", &self.setup),
            komi: draw.field("komi", &self.komi),
            ko_rule: draw.field("koRule", &self.ko_rule),
            forced_pass_only: draw.field("forcedPassOnly", &self.forced_pass_only),
            allow_suicide: draw.field("allowSuicide", &self.allow_suicide),
            max_plies,
        };
        (rules, per_node)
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
        let Board::Cleg(board) = board else {
            return Err("Go needs a Cleg board generator.".into());
        };
        Ok(Self { board, rules })
    }

    fn draw(
        &self,
        [board_seed, _]: [u32; 2],
        draw: &mut Draw<'_>,
    ) -> Result<(Self::Config, Option<Origin>)> {
        let (board, origin, program) = self.board.draw(board_seed, draw)?;
        let (mut rules, per_node) = draw.field("rules", &self.rules);
        if let Some(factor) = per_node {
            rules.max_plies = Some(bounds::resolve(rules.max_plies, factor, board.len())?);
        }
        if rules.setup.is_empty() {
            rules.setup.resize(board.len(), 0);
        }
        let config = super::Config {
            rules,
            cleg: origin.program.clone(),
            program,
        };
        Ok(((board, config), Some(origin)))
    }

    fn build((board, config): Self::Config) -> Result<super::Go> {
        super::Go::on_board(board, config)
    }
}

impl ConfigGenerator {
    pub(crate) fn always_two_seats(&self) -> bool {
        self.rules
            .alternatives()
            .iter()
            .all(|r| r.counts.seats == 2)
    }

    pub fn describe(&self, request: ModelRequest<'_>) -> Result<Contract> {
        let matcher = match request.matcher {
            Some(GameConfigMatcher::Go(m)) => Some(m),
            Some(_) => return Err("Expected a Go gameConfigMatcher.".into()),
            None => None,
        };
        // Only fixed seeds give exact board sizes. Size the common layout for
        // the largest fixed board, but check each program against its own size.
        let sizes = self.board.fixed_sizes()?;
        let largest = sizes.as_ref().and_then(|s| s.last().copied());
        let contract = neural::describe(self.rules.alternatives(), request, largest)?;
        if let Some(m) = matcher {
            m.check_programs(self.board.identities())?;
            if let Some(sizes) = sizes {
                for n in sizes {
                    m.covers_rules(&self.rules, n as u64..=n as u64)?;
                }
            } else {
                let bound = contract.encoder_options["nBound"]
                    .as_u64()
                    .expect("resolved Go descriptor");
                m.covers_rules(&self.rules, 1..=bound)?;
            }
        }
        Ok(contract)
    }
}
