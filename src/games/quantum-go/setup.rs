use super::*;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Resolution {
    Owner,
    Random,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(super) enum ResolutionOrder {
    OpponentsFirst,
    MoverFirst,
}

#[derive(Clone, Copy, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum FailedPlacement {
    Restore,
    #[serde(rename = "keep")]
    KeepResolutions,
    Retry,
}

#[derive(Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct Settings {
    pub(super) players: usize,
    #[serde(deserialize_with = "group_sizes")]
    pub(super) group_sizes: Vec<u64>,
    pub resolution: Resolution,
    pub resolve_same_color: bool,
    pub touch_autocollapse: bool,
    pub resolution_order: ResolutionOrder,
    pub failed_placement: FailedPlacement,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            players: 2,
            group_sizes: vec![1, 2, 3],
            resolution: Resolution::Owner,
            resolve_same_color: true,
            touch_autocollapse: true,
            resolution_order: ResolutionOrder::OpponentsFirst,
            failed_placement: FailedPlacement::Restore,
        }
    }
}

fn group_sizes<'de, D: serde::Deserializer<'de>>(
    input: D,
) -> std::result::Result<Vec<u64>, D::Error> {
    use serde::de::Error;
    const INVALID: &str = "Enter one or more positive integer group sizes.";
    Vec::<u64>::deserialize(input).map_err(|_| D::Error::custom(INVALID))
}

impl Quantum {
    pub fn new(mut config: Value) -> Result<Self> {
        let board = config
            .as_object_mut()
            .and_then(|c| c.remove("board"))
            .map(crate::graph::Graph::parse)
            .transpose()?;
        let rules: Settings = serde_json::from_value(config)
            .map_err(|e| format!("Invalid Quantum Go settings. {e}"))?;
        Self::from_options(board, rules)
    }

    pub(super) fn from_options(
        board: Option<crate::graph::Graph>,
        mut rules: Settings,
    ) -> Result<Self> {
        let board = match board {
            Some(board) => board,
            None => {
                crate::cleg::preset(include_str!("../../../public/board_presets/rect_9_9.cleg"))?
            }
        };
        if rules.group_sizes.is_empty() || rules.group_sizes.contains(&0) {
            return Err("Enter one or more positive integer group sizes.".into());
        }
        rules.group_sizes.sort_unstable();
        rules.group_sizes.dedup();
        let players = rules.players;
        if !(2..=4).contains(&players) {
            return Err("Quantum Go supports 2 to 4 players.".into());
        }
        let stones = &["#282929", "#f9f5e8", "#b44640", "#385d9c"][..players];
        let komi = if players == 2 {
            vec![0., 4.]
        } else {
            vec![0.; players]
        };
        let mut go =
            GoCore::alternating(board, stones.iter().map(|s| s.to_string()).collect(), komi)?;
        go.info.id = GameId::QuantumGo;
        go.info.title = "Quantum Go".into();
        go.info.version = 3;
        go.info.palette.clear();
        go.info.settings.extend([
            Setting::new("Turns per cycle", players.to_string()),
            Setting::new(
                "Allowed group sizes",
                rules
                    .group_sizes
                    .iter()
                    .map(u64::to_string)
                    .collect::<Vec<_>>()
                    .join(", "),
            ),
            Setting::new(
                "Group resolution",
                if rules.resolution == Resolution::Random {
                    "Uniform random choice"
                } else {
                    "Owner chooses"
                },
            ),
            Setting::new(
                "Resolve on same-color contact",
                if rules.resolve_same_color {
                    "Yes"
                } else {
                    "No"
                },
            ),
            Setting::new(
                "Touch autocollapse",
                if rules.touch_autocollapse {
                    "Yes"
                } else {
                    "No"
                },
            ),
            Setting::new(
                "Resolution order",
                match rules.resolution_order {
                    ResolutionOrder::OpponentsFirst => "Opponents first",
                    ResolutionOrder::MoverFirst => "Placing player first",
                },
            ),
            Setting::new(
                "Suicide or superko",
                match rules.failed_placement {
                    FailedPlacement::Restore => "Restore the board and pass",
                    FailedPlacement::KeepResolutions => "Keep earlier groups’ resolutions and pass",
                    FailedPlacement::Retry => "Restore the board and retry",
                },
            ),
        ]);
        // Preserve every requested size in records. Move input indexes only sizes that can fit.
        let group_sizes = rules
            .group_sizes
            .iter()
            .copied()
            .take_while(|&size| size <= go.info.board.len() as u64)
            .map(|size| size as usize)
            .collect();
        Ok(Self {
            go,
            group_sizes,
            rules,
        })
    }
}
