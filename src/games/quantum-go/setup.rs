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
    players: usize,
    #[serde(deserialize_with = "group_sizes")]
    group_sizes: Vec<u64>,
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
    let mut sizes = Vec::<u64>::deserialize(input).map_err(|_| D::Error::custom(INVALID))?;
    if sizes.is_empty() || sizes.contains(&0) {
        return Err(D::Error::custom(INVALID));
    }
    sizes.sort_unstable();
    sizes.dedup();
    Ok(sizes)
}

impl Quantum {
    pub fn new(mut config: Value) -> Result<Self> {
        let board = match config.as_object_mut().and_then(|c| c.remove("board")) {
            Some(board) => crate::graph::Graph::parse(board)?,
            None => {
                crate::cleg::preset(include_str!("../../../public/board_presets/rect_9_9.cleg"))?
            }
        };
        let rules: Settings = serde_json::from_value(config)
            .map_err(|e| format!("Invalid Quantum Go settings. {e}"))?;
        let players = rules.players;
        if !(2..=4).contains(&players) {
            return Err("Quantum Go supports 2 to 4 players.".into());
        }
        let stones = &["#282929", "#f9f5e8", "#b44640", "#385d9c"][..players];
        let turns: Vec<_> = (0..players)
            .map(|p| json!({"player":p,"stones":[p+1]}))
            .collect();
        let mut go = Go::on_board(
            board,
            json!({
                "seatCount":players,"stones":stones,"turns":turns,
                "scoreRule":"area", "komi":if players == 2 {vec![0,4]} else {vec![0;players]}
            }),
        )?;
        go.info.id = "quantum-go";
        go.info.title = "Quantum Go".into();
        go.info.version = 3;
        go.info.palette.clear();
        let mut settings = go.settings();
        settings.push(json!({"label":"Turns per cycle","value":turns.len().to_string()}));
        settings.push(json!({
            "label":"Allowed group sizes","value":rules.group_sizes.iter().map(u64::to_string).collect::<Vec<_>>().join(", ")
        }));
        settings.push(json!({
            "label":"Group resolution","value":if rules.resolution == Resolution::Random {"Uniform random choice"} else {"Owner chooses"}
        }));
        settings.push(json!({
            "label":"Resolve on same-color contact","value":if rules.resolve_same_color {"Yes"} else {"No"}
        }));
        settings.push(json!({
            "label":"Touch autocollapse","value":if rules.touch_autocollapse {"Yes"} else {"No"}
        }));
        settings.push(json!({
            "label":"Resolution order","value":match rules.resolution_order {
                ResolutionOrder::OpponentsFirst => "Opponents first",
                ResolutionOrder::MoverFirst => "Placing player first",
            }
        }));
        settings.push(json!({
            "label":"Suicide or superko","value":match rules.failed_placement {
                FailedPlacement::Restore => "Restore the board and pass",
                FailedPlacement::KeepResolutions => "Keep earlier groups’ resolutions and pass",
                FailedPlacement::Retry => "Restore the board and retry",
            }
        }));
        go.info.extra = json!({"settings":settings});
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
