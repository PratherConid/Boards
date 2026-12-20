//! Measure one specified Cleg board. The result describes this board alone.
use crate::{ai::grid::GridSpec, generated, Result};

#[derive(clap::Args)]
pub struct Args {
    /// Cleg program file.
    path: String,
    /// Seed for this board draw.
    #[arg(long)]
    seed: Option<u32>,
    /// Grid points per embedding unit.
    #[arg(long, default_value_t = 1.)]
    embed_scale: f64,
}

pub fn run(
    Args {
        path,
        seed,
        embed_scale,
    }: Args,
) -> Result<()> {
    let source = std::fs::read_to_string(&path).map_err(|e| format!("Cannot read {path}: {e}"))?;
    let (board, _) = generated::generate(&crate::cleg::Origin { source, seed })?;
    let fit = GridSpec::measure(&board, embed_scale)?;
    println!("{}", serde_json::json!(fit));
    Ok(())
}
