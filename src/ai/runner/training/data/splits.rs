//! Split whole games once. Explicit partitions from imported datasets stand.
use super::{Game, Partition, Result};
use crate::game::Sampler;

pub fn assign(
    games: &mut [Game],
    mut has_training: bool,
    mut rng: Sampler,
    fraction: f64,
) -> Result<()> {
    let mut pending = Vec::new();
    for game in games {
        if game.retained.rows == 0 {
            game.partition = Some(Partition::Empty);
            continue;
        }
        match game.partition {
            Some(Partition::Empty) => {
                return Err("Nonempty game assigned to the empty partition.".into())
            }
            Some(Partition::Train) => has_training = true,
            Some(Partition::Valid) => (),
            None => pending.push(&mut game.partition),
        }
    }

    // The first nonempty collection must leave at least one game to train on.
    rng.shuffle(&mut pending);
    let valid = match pending.len() {
        0 => 0,
        _ if fraction == 0. => 0,
        1 => usize::from(has_training && rng.fraction() < fraction),
        n => ((n as f64 * fraction).round_ties_even() as usize).clamp(1, n - 1),
    };
    for (i, partition) in pending.into_iter().enumerate() {
        *partition = Some(if i < valid {
            Partition::Valid
        } else {
            Partition::Train
        });
    }
    Ok(())
}
