//! Inspect the unprojected coordinates before choosing training bounds.
use super::{streams::Streams, Options};
use crate::{
    ai::{grid::GridSpec, Evaluate},
    generated, GameOperation, Result,
};

struct Check<'a>(&'a GridSpec);

impl GameOperation for Check<'_> {
    type Output = usize;

    fn apply<G: Evaluate>(self, game: G) -> Result<Self::Output> {
        self.0.check(&game.info().board)?;
        Ok(game.info().board.len())
    }
}

/// Use the exact indexed draws without loading weights or running search.
/// Reversed seats share one draw. A failed draw must never be resampled.
pub(super) fn preflight(o: &Options, paired: bool) -> Result<()> {
    let grid = o.grid.as_ref().ok_or("Preflight requires --grid.")?;
    let shape = grid.shape()?;
    let mut vertices = 0u64;
    let stride = if paired { 2 } else { 1 };
    for offset in (0..o.games).step_by(stride) {
        let index = o.index(offset);
        let streams = Streams::seeded(o.seed, &o.split, index, paired);
        let task = || format!("{} task {index}, run seed {}", o.split, o.seed);
        let setup = o
            .pool
            .draw(&streams, o.branch)
            .map_err(|e| format!("{}: {e}", task()))?;
        vertices += crate::with_game(setup.config, Check(grid)).map_err(|e| {
            let [draw, seed] = streams.setup_seeds();
            let board = setup
                .origin
                .generator
                .as_ref()
                .and_then(|g| g["program"]["seed"].as_u64())
                .unwrap_or(u64::from(draw));
            format!(
                "{}, source {}, board seed {board}, setup seed {seed}: {e}",
                task(),
                setup.origin.source
            )
        })? as u64;
    }
    let draws = o.games / stride;
    println!(
        "{}",
        serde_json::json!({
            "draws":draws, "vertices":vertices, "grid":grid,
            "occupiedFraction":vertices as f64 / draws as f64 / shape.cells as f64,
            "geometryBytesPerRow":4 * shape.cells * shape.channels,
        })
    );
    Ok(())
}

pub fn run(mut args: impl Iterator<Item = String>) -> Result<()> {
    let path = args.next().ok_or("Specify a Cleg program file.")?;
    let mut samples = 1u32;
    let mut scale = 1.;
    while let Some(key) = args.next() {
        let value = args
            .next()
            .ok_or_else(|| format!("Missing value for {key}."))?;
        match key.as_str() {
            "--embed-scale" => scale = value.parse().map_err(|_| "Invalid scale.")?,
            "--samples" => samples = value.parse().map_err(|_| "Invalid sample count.")?,
            _ => return Err(format!("Unknown grid option {key}.")),
        }
    }
    let source = std::fs::read_to_string(&path).map_err(|e| format!("Cannot read {path}: {e}"))?;
    let mut grid = None;
    for seed in 0..samples {
        let (board, _) =
            generated::generate(&source, seed).map_err(|e| format!("Cleg seed {seed}: {e}"))?;
        grid = Some(
            GridSpec::covering(grid, &board, scale)
                .map_err(|e| format!("Cleg seed {seed}: {e}"))?,
        );
    }
    let fit = grid.ok_or("Use at least one sample.")?;
    println!("{}", serde_json::json!(fit));
    Ok(())
}
