//! Every policy offset has the same sparse legal-action representation.
//! Each column is packed by offset, then by row, then in legal action order.
use crate::{
    ai::{
        ports::Tensor,
        python::pack::{floats, indices, Packed},
        runner::game_record::{score_margins, Pick},
    },
    Result,
};

pub(super) fn append(
    buffer: &mut Vec<u8>,
    supervision: &[Tensor],
    batch: &Packed,
    picks: &[Pick],
    extras: usize,
    policy_count: usize,
) -> Result<()> {
    let counts = &batch.counts;
    for port in supervision {
        let start = buffer.len();
        if port.axis == "actions" {
            for offset in 0..policy_count {
                policy_column(buffer, &port.name, picks, offset, counts.vertices, extras)?;
            }
            counts.check(port, buffer.len() - start)?;
            continue;
        }
        for (i, pick) in picks.iter().enumerate() {
            let n = pick.game.topology.vertices();
            let decision = pick.decision;
            match port.name.as_str() {
                "weight" => buffer.extend(decision.weight().to_le_bytes()),
                "pairwiseAhead" => floats(buffer, &pick.game.terminal.pairwise_ahead),
                "utilities" => floats(buffer, &pick.game.terminal.utilities),
                "scoreScale" => buffer.extend(pick.game.score_scale.to_le_bytes()),
                "scores" | "scoreMargins" if pick.game.score_scale == 0. => {
                    buffer.resize(buffer.len() + 4 * port.dims[0], 0)
                }
                "scores" | "scoreMargins" => {
                    let scores = pick
                        .game
                        .terminal
                        .scores
                        .as_deref()
                        .ok_or("Missing terminal scores.")?;
                    let bytes = |x: f64| (x as f32).to_le_bytes();
                    if port.name == "scores" {
                        buffer.extend(scores.iter().copied().flat_map(bytes));
                    } else {
                        buffer.extend(score_margins(scores).flat_map(bytes));
                    }
                }
                "temporal" => floats(buffer, &decision.temporal.outcomes),
                "varianceTime" => floats(buffer, &decision.temporal.variance_time),
                "hasTemporalScores" => {
                    floats(
                        buffer,
                        &decision
                            .temporal
                            .score_valid
                            .map(|valid| f32::from(u8::from(valid))),
                    );
                }
                "temporalScores" if decision.temporal.scores.is_empty() => {
                    buffer.resize(buffer.len() + 4 * port.dims.iter().product::<usize>(), 0)
                }
                "temporalScores" => floats(buffer, &decision.temporal.scores),
                "owner" => indices(buffer, &pick.game.owner),
                "futureOccupancy" => {
                    for i in 0..n {
                        for board in &decision.future {
                            buffer.extend((board[i] as i64).to_le_bytes());
                        }
                    }
                }
                "graph" => {
                    buffer.extend(std::iter::repeat_n((i as i64).to_le_bytes(), n).flatten())
                }
                "sizes" => buffer.extend((n as f32).to_le_bytes()),
                _ => return Err(format!("Missing training target {}", port.name)),
            }
        }
        counts.check(port, buffer.len() - start)?;
    }
    Ok(())
}

fn policy_column(
    buffer: &mut Vec<u8>,
    name: &str,
    picks: &[Pick],
    offset: usize,
    vertices: usize,
    extras: usize,
) -> Result<()> {
    let mut base = 0;
    for (i, pick) in picks.iter().enumerate() {
        let policy = pick.policy(offset);
        let n = pick.game.topology.vertices();
        match name {
            "legal" => {
                // All site logits precede all extra logits, for every offset.
                for &(action, _) in policy {
                    let index = if action < n {
                        base + action
                    } else if action - n < extras {
                        vertices + i * extras + (action - n)
                    } else {
                        return Err("Target action exceeds the policy layout.".into());
                    };
                    buffer.extend((index as i64).to_le_bytes());
                }
            }
            "sample" => {
                buffer.extend(std::iter::repeat_n((i as i64).to_le_bytes(), policy.len()).flatten())
            }
            "target" => buffer.extend(policy.iter().flat_map(|(_, p)| p.to_le_bytes())),
            _ => return Err(format!("Missing policy column {name}")),
        }
        base += n;
    }
    Ok(())
}
