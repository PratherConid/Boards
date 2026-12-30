//! Select optional rule facts once per model. Presence of a neural input
//! never determines which outputs are valid for a particular game.
use super::{checked, Counts, Descriptor, Result, Rules};
use serde::Deserialize;

#[derive(Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
pub(super) struct TurnMask {
    exists: bool,
    player: Option<Vec<bool>>,
    stones: Option<Vec<bool>>,
    protected: Option<Vec<bool>>,
    friendly: Option<Vec<bool>>,
}

pub(super) enum RuleInput {
    Seat(usize),
    Color(usize),
    Turn(usize),
    Player(usize, usize),
    Offered(usize, u64),
    Protected(usize, u64),
    Friendly(usize, u64),
    ForcedPassOnly,
}

impl RuleInput {
    pub fn select(c: Counts, input: &Descriptor, names: &mut Vec<String>) -> Result<Vec<Self>> {
        use RuleInput::*;
        let mut channels = Vec::new();
        let mut add = |name, channel| {
            names.push(name);
            channels.push(channel);
        };
        for (s, &on) in checked(&input.seat_exists, c.seats, "seatExists")?
            .iter()
            .enumerate()
        {
            if on {
                add(format!("seatExists.{s}"), Seat(s));
            }
        }
        for (i, &on) in checked(&input.color_exists, c.colors, "colorExists")?
            .iter()
            .enumerate()
        {
            if on {
                add(format!("colorExists.{}", i + 1), Color(i));
            }
        }
        for (t, mask) in checked(&input.turns, c.turns, "turns")?.iter().enumerate() {
            let Some(turn) = mask else { continue };
            if turn.exists {
                add(format!("turns.{t}.exists"), Turn(t));
            }
            for (s, &on) in checked(&turn.player, c.seats, format_args!("turns[{t}].player"))?
                .iter()
                .enumerate()
            {
                if on {
                    add(format!("turns.{t}.player.{s}"), Player(t, s));
                }
            }
            for (field, mask, channel) in [
                ("stones", &turn.stones, Offered as fn(usize, u64) -> Self),
                ("protected", &turn.protected, Protected),
                ("friendly", &turn.friendly, Friendly),
            ] {
                let row = checked(mask, c.colors, format_args!("turns[{t}].{field}"))?;
                for (i, &on) in row.iter().enumerate() {
                    if on {
                        add(
                            format!("turns.{t}.{field}.{}", i + 1),
                            channel(t, (i + 1) as u64),
                        );
                    }
                }
            }
        }
        if input.forced_pass_only {
            add("forcedPassOnly".into(), ForcedPassOnly);
        }
        Ok(channels)
    }

    pub fn value(self, rules: &Rules) -> bool {
        use RuleInput::*;
        let turns = &rules.turns;
        match self {
            Seat(s) => s < rules.counts.seats,
            Color(c) => c < rules.counts.colors,
            Turn(t) => t < turns.len(),
            Player(t, s) => turns.get(t).is_some_and(|v| v.player.index() == s),
            Offered(t, c) => turns.get(t).is_some_and(|v| v.stones.contains(&c)),
            Protected(t, c) => turns.get(t).is_some_and(|v| v.protected.contains(&c)),
            Friendly(t, c) => turns.get(t).is_some_and(|v| v.friendly.contains(&c)),
            ForcedPassOnly => rules.forced_pass_only,
        }
    }
}
