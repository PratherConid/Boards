//! Measure one specified Cleg board. The result describes this board alone.
use crate::{ai::grid::GridSpec, generated, Result};

pub fn run(mut args: impl Iterator<Item = String>) -> Result<()> {
    let path = args.next().ok_or("Specify a Cleg program file.")?;
    let mut seed = None;
    let mut scale = 1.;
    while let Some(key) = args.next() {
        let value = args
            .next()
            .ok_or_else(|| format!("Missing value for {key}."))?;
        match key.as_str() {
            "--embed-scale" => scale = value.parse().map_err(|_| "Invalid scale.")?,
            "--seed" => seed = Some(value.parse().map_err(|_| "Invalid Cleg seed.")?),
            _ => return Err(format!("Unknown grid option {key}.")),
        }
    }
    let source = std::fs::read_to_string(&path).map_err(|e| format!("Cannot read {path}: {e}"))?;
    let (board, _) = generated::generate(&crate::cleg::Origin { source, seed })?;
    let fit = GridSpec::measure(&board, scale)?;
    println!("{}", serde_json::json!(fit));
    Ok(())
}
