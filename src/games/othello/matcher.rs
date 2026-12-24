use super::MIN_SIDE;
use crate::{
    ai::matching::{Choice, Number},
    graph::Grid,
    Result,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ModelMatcher {
    dimensions: Choice<DimensionsMatcher>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct DimensionsMatcher {
    width: Number<u64>,
    height: Number<u64>,
}

impl ModelMatcher {
    pub fn read(value: Value) -> Result<Self> {
        let mut m: Self = serde_json::from_value(value).map_err(|e| e.to_string())?;
        m.dimensions.validate("dimensions", |d| {
            d.width.validate("width", |n| n >= MIN_SIDE as u64)?;
            d.height.validate("height", |n| n >= MIN_SIDE as u64)
        })?;
        Ok(m)
    }

    pub fn matches(&self, grid: Grid) -> bool {
        self.dimensions
            .accepts(|d| d.width.matches(grid.width as u64) && d.height.matches(grid.height as u64))
    }

    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    pub(super) fn covers(
        &self,
        dimensions: &crate::ai::generation::Generator<crate::generated::Dimensions>,
    ) -> Result<()> {
        use crate::ai::generation::coverage::{check, fields, number, Cases};

        check(dimensions, &self.dimensions, |d, ms| {
            let mut cases = Cases::all(ms.len());
            cases.and("width", number(&d.width, &fields(ms, |m| &m.width)))?;
            cases.and("height", number(&d.height, &fields(ms, |m| &m.height)))?;
            Ok(cases)
        })
    }
}
