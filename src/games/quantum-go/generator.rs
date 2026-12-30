use super::setup::{FailedPlacement, Resolution, ResolutionOrder, Settings};
use crate::{
    ai::generation::{GeneratedVec, Generator, Literal},
    generated::{fields, Board, Fields},
    Result,
};

impl Literal for Resolution {}
impl Literal for ResolutionOrder {}
impl Literal for FailedPlacement {}

fields! {
    pub(crate) struct Rules => Values {
        players: Generator<u64> => "players",
        group_sizes: GeneratedVec<Generator<u64>> => "groupSizes",
        resolution: Generator<Resolution> => "resolution",
        resolution_order: Generator<ResolutionOrder> => "resolutionOrder",
        resolve_same_color: Generator<bool> => "resolveSameColor",
        touch_autocollapse: Generator<bool> => "touchAutocollapse",
        failed_placement: Generator<FailedPlacement> => "failedPlacement",
    }
}

impl Rules {
    pub(crate) fn always_two_seats(&self) -> bool {
        self.players.as_ref().map_or_else(
            || Settings::default().players == 2,
            |players| players.within(|n| n == 2),
        )
    }
}

impl Fields for Rules {
    type Game = super::Quantum;

    fn build(fields: Values, board: Option<crate::graph::Graph>) -> Result<Self::Game> {
        let defaults = Settings::default();
        Self::Game::from_options(
            board,
            Settings {
                players: fields.players.map_or(defaults.players, |n| n as usize),
                group_sizes: fields.group_sizes.unwrap_or(defaults.group_sizes),
                resolution: fields.resolution.unwrap_or(defaults.resolution),
                resolution_order: fields.resolution_order.unwrap_or(defaults.resolution_order),
                resolve_same_color: fields
                    .resolve_same_color
                    .unwrap_or(defaults.resolve_same_color),
                touch_autocollapse: fields
                    .touch_autocollapse
                    .unwrap_or(defaults.touch_autocollapse),
                failed_placement: fields.failed_placement.unwrap_or(defaults.failed_placement),
            },
        )
    }

    fn validate(&self, _: Option<&Board>) -> Result<()> {
        if self
            .players
            .as_ref()
            .is_some_and(|v| !v.within(|n| (2..=4).contains(&n)))
        {
            return Err("Quantum Go supports 2 to 4 players.".into());
        }
        if let Some(sizes) = &self.group_sizes {
            if sizes
                .alternatives()
                .iter()
                .any(|row| row.is_empty() || row.iter().any(|s| s.bounds().0 == 0))
            {
                return Err("Enter one or more positive integer group sizes.".into());
            }
        }
        Ok(())
    }
}
