//! Every policy offset has the same sparse legal-action representation.
//! Each column is packed by offset, then by row, then in legal action order.
use crate::{
    ai::{
        encoder::Axis,
        ports::Tensor,
        python::pack::{floats, Packed},
        runner::game_record::{score_margins, Pick},
    },
    Result,
};

pub(super) fn append(
    buffer: &mut Vec<u8>,
    supervision: &[Tensor],
    batch: &Packed,
    picks: &[Pick],
    policy_count: usize,
) -> Result<()> {
    let counts = &batch.counts;
    for port in supervision {
        let start = buffer.len();
        if port.axis == "actions" {
            for offset in 0..policy_count {
                policy_column(buffer, &port.name, picks, offset, counts.vertices)?;
            }
            counts.check(port, buffer.len() - start)?;
            continue;
        }
        for (i, pick) in picks.iter().enumerate() {
            let n = pick.game.topology.vertices();
            let decision = pick.decision;
            let axes = &pick.game.outputs;
            let terminal = &pick.game.terminal;
            let temporal = &decision.temporal;
            match port.name.as_str() {
                "weight" => buffer.extend(decision.weight().to_le_bytes()),
                "pairMask" => mask(buffer, &axes.pairs)?,
                "scoreMask" => mask(buffer, &axes.scores)?,
                "utilityMask" => mask(buffer, &axes.utilities)?,
                "ownershipMask" => mask(buffer, &axes.ownership)?,
                "occupancyMask" => mask(buffer, &axes.occupancy)?,
                "pairwiseAhead" => scatter(
                    buffer,
                    &axes.pairs,
                    1,
                    3,
                    terminal.pairwise_ahead.iter().copied(),
                )?,
                "utilities" => {
                    // A solo game has a terminal value but no relative utility target.
                    let values = if axes.utilities.len() == 0 {
                        &[][..]
                    } else {
                        &terminal.utilities[..]
                    };
                    scatter(buffer, &axes.utilities, 1, 1, values.iter().copied())?;
                }
                "scoreScale" => buffer.extend(pick.game.score_scale.to_le_bytes()),
                "scores" | "scoreMargins" if pick.game.score_scale == 0. => {
                    buffer.resize(buffer.len() + 4 * port.dims[0], 0)
                }
                "scores" | "scoreMargins" => {
                    let scores = terminal
                        .scores
                        .as_deref()
                        .ok_or("Missing terminal scores.")?;
                    if port.name == "scores" {
                        scatter(buffer, &axes.scores, 1, 1, scores.iter().map(|&x| x as f32))?;
                    } else {
                        scatter(
                            buffer,
                            &axes.pairs,
                            1,
                            1,
                            score_margins(scores).map(|x| x as f32),
                        )?;
                    }
                }
                "temporal" => scatter(
                    buffer,
                    &axes.pairs,
                    port.dims[0],
                    3,
                    temporal.outcomes.iter().copied(),
                )?,
                "varianceTime" => scatter(
                    buffer,
                    &axes.pairs,
                    1,
                    1,
                    temporal.variance_time.iter().copied(),
                )?,
                "hasTemporalScores" => {
                    floats(
                        buffer,
                        &temporal.score_valid.map(|valid| f32::from(u8::from(valid))),
                    );
                }
                "temporalScores" if temporal.scores.is_empty() => {
                    buffer.resize(buffer.len() + 4 * port.dims.iter().product::<usize>(), 0)
                }
                "temporalScores" => scatter(
                    buffer,
                    &axes.scores,
                    port.dims[0],
                    1,
                    temporal.scores.iter().copied(),
                )?,
                "owner" => {
                    for &owner in &pick.game.owner {
                        let id = if owner == -1 {
                            -1
                        } else {
                            axes.ownership.slot(owner as usize)? as i64
                        };
                        buffer.extend(id.to_le_bytes());
                    }
                }
                "futureOccupancy" => {
                    for i in 0..n {
                        for board in &decision.future {
                            let class = axes.occupancy.slot(
                                usize::try_from(board[i]).map_err(|_| "Invalid occupancy.")?,
                            )?;
                            buffer.extend((class as i64).to_le_bytes());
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

fn mask(buffer: &mut Vec<u8>, axis: &Axis) -> Result<()> {
    scatter(buffer, axis, 1, 1, std::iter::repeat_n(1., axis.len()))
}

/// Write [horizon, channel, component] directly into the learner buffer.
/// A zero-length local axis (e.g. solo pairs) still reserves its model slots.
fn scatter(
    buffer: &mut Vec<u8>,
    axis: &Axis,
    horizons: usize,
    components: usize,
    mut values: impl Iterator<Item = f32>,
) -> Result<()> {
    let start = buffer.len();
    buffer.resize(start + 4 * horizons * axis.width() * components, 0);
    let (out, _) = buffer[start..].as_chunks_mut::<4>();
    for h in 0..horizons {
        for &slot in axis.slots() {
            let offset = (h * axis.width() + slot) * components;
            for dest in &mut out[offset..offset + components] {
                *dest = values
                    .next()
                    .ok_or("Missing training label.")?
                    .to_le_bytes();
            }
        }
    }
    if values.next().is_some() {
        return Err("Too many training labels.".into());
    }
    Ok(())
}

fn policy_column(
    buffer: &mut Vec<u8>,
    name: &str,
    picks: &[Pick],
    offset: usize,
    vertices: usize,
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
                    } else {
                        let extras = &pick.game.outputs.extras;
                        vertices + i * extras.width() + extras.slot(action - n)?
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
