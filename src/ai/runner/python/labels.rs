//! The loss sees a sparse list of legal logits per row. Site logits from
//! every board precede all extra logits in the flattened policy.
use super::pack::Packed;
use crate::{
    ai::{ports::Ports, tensors::Input},
    Result,
};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize)]
pub struct Target {
    pub actions: Vec<usize>,
    pub probabilities: Vec<f32>,
    pub weight: f32,
    pub utility: Vec<f32>,
    pub temporal: Vec<f32>,
}

pub struct Sample<'a> {
    pub input: &'a Input,
    pub target: &'a Target,
    pub owner: &'a [i64],
}

pub(super) fn append(
    buffer: &mut Vec<u8>,
    ports: &Ports,
    batch: &Packed,
    samples: &[Sample],
    extras: usize,
) -> Result<()> {
    let counts = &batch.counts;
    for port in &ports.supervision {
        let start = buffer.len();
        let mut base = 0;
        for (i, sample) in samples.iter().enumerate() {
            let n = sample.input.vertices();
            let target = sample.target;
            match port.name.as_str() {
                "legal" => {
                    for &action in &target.actions {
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
                "sample" => buffer.extend(
                    std::iter::repeat_n((i as i64).to_le_bytes(), target.actions.len()).flatten(),
                ),
                "target" => super::pack::floats(buffer, &target.probabilities),
                "weight" => buffer.extend(target.weight.to_le_bytes()),
                "utility" => super::pack::floats(buffer, &target.utility),
                "temporal" => super::pack::floats(buffer, &target.temporal),
                "owner" => super::pack::indices(buffer, sample.owner),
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
