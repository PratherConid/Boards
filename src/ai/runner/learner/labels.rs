//! The loss sees a sparse list of legal logits per row. Site logits from
//! every board precede all extra logits in the flattened policy.
use crate::{
    ai::{
        ports::Ports,
        python::pack::{floats, indices, Packed},
        runner::game_record::Pick,
    },
    Result,
};

pub(super) fn append(
    buffer: &mut Vec<u8>,
    ports: &Ports,
    batch: &Packed,
    picks: &[Pick],
    extras: usize,
) -> Result<()> {
    let counts = &batch.counts;
    for port in &ports.supervision {
        let start = buffer.len();
        let mut base = 0;
        for (i, pick) in picks.iter().enumerate() {
            let n = pick.game.topology.vertices();
            let decision = pick.decision();
            let policy = pick.row().policy.as_ref();
            match port.name.as_str() {
                "legal" => {
                    for &(action, _) in policy {
                        let index = if action < n {
                            base + action
                        } else if action - n < extras {
                            counts.vertices + i * extras + (action - n)
                        } else {
                            return Err("Target action exceeds the policy layout.".into());
                        };
                        buffer.extend((index as i64).to_le_bytes());
                    }
                }
                "sample" => buffer
                    .extend(std::iter::repeat_n((i as i64).to_le_bytes(), policy.len()).flatten()),
                "target" => buffer.extend(policy.iter().flat_map(|(_, p)| p.to_le_bytes())),
                "weight" => buffer.extend(decision.weight().to_le_bytes()),
                "pairwiseAhead" => floats(buffer, &pick.game.terminal.pairwise_ahead),
                "utilities" => floats(buffer, &pick.game.terminal.utilities),
                "scoreScale" => buffer.extend(pick.game.score_scale.to_le_bytes()),
                "scores" if pick.game.score_scale == 0. => {
                    buffer.resize(buffer.len() + 4 * port.dims[0], 0)
                }
                "scores" => buffer.extend(
                    pick.game
                        .terminal
                        .scores
                        .iter()
                        .flat_map(|&x| (x as f32).to_le_bytes()),
                ),
                "temporal" => floats(buffer, &decision.temporal),
                "owner" => indices(buffer, &pick.game.owner),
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
