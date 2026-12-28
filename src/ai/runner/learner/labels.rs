//! The loss sees a sparse list of legal logits per row. Site logits from
//! every board precede all extra logits in the flattened policy.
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
) -> Result<()> {
    let counts = &batch.counts;
    for port in supervision {
        let start = buffer.len();
        let mut base = 0;
        for (i, pick) in picks.iter().enumerate() {
            let n = pick.game.topology.vertices();
            let decision = pick.decision;
            let policy = pick.row.policy.as_ref();
            let packed = |action: usize| -> Result<i64> {
                if action < n {
                    Ok((base + action) as i64)
                } else if action - n < extras {
                    Ok((counts.vertices + i * extras + (action - n)) as i64)
                } else {
                    Err("Target action exceeds the policy layout.".into())
                }
            };
            match port.name.as_str() {
                "legal" => {
                    for &(action, _) in policy {
                        buffer.extend(packed(action)?.to_le_bytes());
                    }
                }
                "futureActions" => {
                    // Sparse one-hot target. Index zero means an all-zero
                    // vector, so even the first site's index is shifted by one.
                    let k = port.dims[0];
                    let actions = pick.future_actions(k);
                    for &action in actions {
                        buffer.extend((packed(action)? + 1).to_le_bytes());
                    }
                    buffer.resize(buffer.len() + 8 * (k - actions.len()), 0);
                }
                "sample" => buffer
                    .extend(std::iter::repeat_n((i as i64).to_le_bytes(), policy.len()).flatten()),
                "target" => buffer.extend(policy.iter().flat_map(|(_, p)| p.to_le_bytes())),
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
            base += n;
        }
        counts.check(port, buffer.len() - start)?;
    }
    Ok(())
}
