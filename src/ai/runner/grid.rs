//! Inspect the unprojected coordinates before choosing training bounds.
use crate::{ai::grid::GridSpec, generated, Result};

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
