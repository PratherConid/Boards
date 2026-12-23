//! A match pair shares one rectangle, including any choice of both axes.
use super::{Othello, MIN_SIDE};
use crate::{
    ai::{
        generation::{Draw, Generator},
        Contract, GameConfigMatcher, ModelRequest,
    },
    generated::{Dimensions, Generate, Origin},
    graph::Grid,
    Result,
};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ConfigGenerator {
    dimensions: Generator<Dimensions>,
}

impl Generate for ConfigGenerator {
    type Game = Othello;
    type Config = Grid;

    fn read(value: Value) -> Result<Self> {
        let g: Self = serde_json::from_value(value).map_err(|e| e.to_string())?;
        for dims in g.dimensions.alternatives() {
            dims.check(MIN_SIDE as u64, MIN_SIDE as u64)?;
        }
        Ok(g)
    }

    fn draw(&self, _: [u32; 2], draw: &mut Draw<'_>) -> Result<(Grid, Option<Origin>)> {
        Ok((draw.field("dimensions", &self.dimensions), None))
    }

    fn build(grid: Grid) -> Result<Othello> {
        Othello::on_grid(grid)
    }
}

impl ConfigGenerator {
    pub fn describe(&self, request: ModelRequest<'_>) -> Result<Contract> {
        if let Some(matcher) = request.matcher {
            let GameConfigMatcher::Othello(m) = matcher else {
                return Err("Expected an Othello gameConfigMatcher.".into());
            };
            for dims in self.dimensions.alternatives() {
                m.covers(&dims.width, &dims.height)?;
            }
        }
        Othello::describe(request)
    }
}

/// The standalone --sizes shortcut creates one fixed generator per size.
pub(crate) fn size_generator(size: &str) -> Result<Value> {
    let (w, h) = size.split_once('x').unwrap_or((size, size));
    let fixed = |s: &str| {
        s.parse::<u64>()
            .map_err(|_| format!("Invalid Othello size '{s}'."))
    };
    Ok(json!({"game":"othello","dimensions":{"width":fixed(w)?,"height":fixed(h)?}}))
}
