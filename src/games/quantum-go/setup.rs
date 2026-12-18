use super::*;

#[derive(Clone, Copy)]
pub(super) enum ResolutionOrder {
    OpponentsFirst,
    MoverFirst,
}

#[derive(Clone, Copy, PartialEq)]
pub(super) enum FailedPlacement {
    Restore,
    KeepResolutions,
    Retry,
}

fn group_sizes(raw: Value) -> Result<Vec<u64>> {
    const INVALID: &str = "Enter one or more positive integer group sizes.";
    let mut sizes: Vec<u64> = serde_json::from_value(raw).map_err(|_| INVALID)?;
    if sizes.is_empty() || sizes.contains(&0) {
        return Err(INVALID.into());
    }
    sizes.sort_unstable();
    sizes.dedup();
    Ok(sizes)
}

impl Quantum {
    pub fn new(mut config: Value) -> Result<Self> {
        let sizes = group_sizes(config["groupSizes"].take())?;
        config["groupSizes"] = json!(sizes);
        let board = config
            .as_object_mut()
            .and_then(|c| c.remove("board"))
            .ok_or("Quantum Go needs a board.")?;
        let random = match config["resolution"].as_str() {
            Some("owner") => false,
            Some("random") => true,
            _ => return Err("Choose owner or random group resolution.".into()),
        };
        let resolve_same_color = config["resolveSameColor"]
            .as_bool()
            .ok_or("Choose whether same-color contact triggers resolution.")?;
        let touch_autocollapse = config["touchAutocollapse"]
            .as_bool()
            .ok_or("Choose whether touch autocollapse is enabled.")?;
        let order = match config["resolutionOrder"].as_str() {
            Some("opponents-first") => ResolutionOrder::OpponentsFirst,
            Some("mover-first") => ResolutionOrder::MoverFirst,
            _ => return Err("Choose opponents-first or mover-first resolution order.".into()),
        };
        let failure_rule = match config["failedPlacement"].as_str() {
            Some("restore") => FailedPlacement::Restore,
            Some("keep") => FailedPlacement::KeepResolutions,
            Some("retry") => FailedPlacement::Retry,
            _ => return Err("Choose restore, keep, or retry for failed placements.".into()),
        };
        let players = config["players"]
            .as_u64()
            .filter(|n| (2..=4).contains(n))
            .ok_or("Quantum Go supports 2 to 4 players.")? as usize;
        let stones = &["#282929", "#f9f5e8", "#b44640", "#385d9c"][..players];
        let turns: Vec<_> = (0..players)
            .map(|p| json!({"player":p,"stones":[p+1]}))
            .collect();
        let mut go = Go::new(json!({
            "board":board, "seatCount":players,"stones":stones,"turns":turns,
            "scoreRule":"area", "komi":if players == 2 {vec![0,4]} else {vec![0;players]}
        }))?;
        go.info.id = "quantum-go";
        go.info.title = "Quantum Go".into();
        go.info.version = 3;
        go.info.palette.clear();
        let mut settings = go.settings();
        settings.push(json!({
            "label":"Allowed group sizes","value":sizes.iter().map(u64::to_string).collect::<Vec<_>>().join(", ")
        }));
        settings.push(json!({
            "label":"Group resolution","value":if random {"Uniform random choice"} else {"Owner chooses"}
        }));
        settings.push(json!({
            "label":"Resolve on same-color contact","value":if resolve_same_color {"Yes"} else {"No"}
        }));
        settings.push(json!({
            "label":"Touch autocollapse","value":if touch_autocollapse {"Yes"} else {"No"}
        }));
        settings.push(json!({
            "label":"Resolution order","value":match order {
                ResolutionOrder::OpponentsFirst => "Opponents first",
                ResolutionOrder::MoverFirst => "Placing player first",
            }
        }));
        settings.push(json!({
            "label":"Suicide or superko","value":match failure_rule {
                FailedPlacement::Restore => "Restore the board and pass",
                FailedPlacement::KeepResolutions => "Keep earlier groups’ resolutions and pass",
                FailedPlacement::Retry => "Restore the board and retry",
            }
        }));
        go.info.extra = json!({"settings":settings});
        go.info.resolved = Some(config);
        go.info.features.chance = true;
        go.info.features.transition = true;
        // Preserve every configured size in records, even if it can't fit this board.
        let group_sizes = sizes
            .into_iter()
            .take_while(|&size| size <= go.info.board.len() as u64)
            .map(|size| size as usize)
            .collect();
        Ok(Self {
            go,
            group_sizes,
            random,
            resolve_same_color,
            touch_autocollapse,
            order,
            failure_rule,
        })
    }
}
