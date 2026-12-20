use crate::{ai::matching::Number, graph::Grid, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ModelMatcher {
    width: Number<u64>,
    height: Number<u64>,
}

impl ModelMatcher {
    pub fn read(value: Value) -> Result<Self> {
        let matcher: Self = serde_json::from_value(value).map_err(|e| e.to_string())?;
        matcher.width.validate("width", |n| n >= 2)?;
        matcher.height.validate("height", |n| n >= 2)?;
        Ok(matcher)
    }

    pub fn matches(&self, grid: Grid) -> bool {
        self.width.matches(grid.width as u64) && self.height.matches(grid.height as u64)
    }
}
