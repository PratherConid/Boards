//! Distributions used by training sources. Checking their support is a
//! deterministic operation and never requires a random stream.
use super::matching;
use crate::{game::Sampler, sampling::WeightedIndex, Result};
use bigdecimal::{BigDecimal, ToPrimitive};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum Spec<T> {
    Fixed { value: T },
    WeightedChoice { values: Vec<T>, weights: Vec<u64> },
    Uniform { min: f64, max: f64 },
    DiscreteUniform { min: f64, max: f64, step: f64 },
}

#[derive(Deserialize)]
#[serde(try_from = "Spec<T>", bound(deserialize = "T: Deserialize<'de>"))]
pub enum Choice<T> {
    Fixed(T),
    Weighted(Vec<T>, WeightedIndex),
}

impl<T> TryFrom<Spec<T>> for Choice<T> {
    type Error = String;

    fn try_from(spec: Spec<T>) -> Result<Self> {
        match spec {
            Spec::Fixed { value } => Ok(Self::Fixed(value)),
            Spec::WeightedChoice { values, weights } => {
                if values.len() != weights.len() {
                    return Err("Give each value exactly one weight.".into());
                }
                Ok(Self::Weighted(values, WeightedIndex::new(weights)?))
            }
            _ => Err("This field only supports fixed and weightedChoice.".into()),
        }
    }
}

impl<T: Copy> Choice<T> {
    pub fn draw(&self, mut rng: Sampler) -> T {
        match self {
            Self::Fixed(v) => *v,
            Self::Weighted(values, weights) => values[weights.draw(&mut rng)],
        }
    }

    pub fn all(&self, test: impl Fn(&T) -> bool) -> bool {
        match self {
            Self::Fixed(v) => test(v),
            Self::Weighted(values, _) => values.iter().all(test),
        }
    }
}

#[derive(Deserialize)]
#[serde(try_from = "Spec<f64>")]
pub enum Number {
    Choice(Choice<f64>),
    Uniform { min: f64, max: f64 },
    DiscreteUniform(Grid),
}

/// Keep decimal steps exact up to the conversion to a concrete game value.
/// For example the fourth point starting at 0 with step 0.1 must match 0.3.
pub struct Grid {
    min: BigDecimal,
    step: BigDecimal,
    count: u64,
}

impl Grid {
    fn new(min: f64, max: f64, step: f64) -> Result<Self> {
        if step <= 0. {
            return Err("A discreteUniform step must be positive.".into());
        }
        let decimal = |v: f64| {
            v.to_string()
                .parse::<BigDecimal>()
                .map_err(|e| e.to_string())
        };
        let min = decimal(min)?;
        let step = decimal(step)?;
        let span = decimal(max)? - &min;
        let count = ((&span - &span % &step) / &step)
            .to_u64()
            .and_then(|n| n.checked_add(1))
            .ok_or("Too many discreteUniform values for a 64-bit draw.")?;
        Ok(Self { min, step, count })
    }

    fn at(&self, index: u64) -> f64 {
        (&self.min + &self.step * index)
            .to_f64()
            .expect("bounded decimal")
    }
}

impl TryFrom<Spec<f64>> for Number {
    type Error = String;

    fn try_from(spec: Spec<f64>) -> Result<Self> {
        match spec {
            Spec::Uniform { min, max } | Spec::DiscreteUniform { min, max, .. } if min > max => {
                Err("A generator needs min <= max.".into())
            }
            Spec::Uniform { min, max } => Ok(Self::Uniform { min, max }),
            Spec::DiscreteUniform { min, max, step } => {
                Grid::new(min, max, step).map(Self::DiscreteUniform)
            }
            choice => Choice::try_from(choice).map(Self::Choice),
        }
    }
}

impl Number {
    /// The game supplies a contiguous numeric domain.
    pub fn within(&self, valid: impl Fn(f64) -> bool) -> bool {
        match self {
            Self::Choice(c) => c.all(|&n| valid(n)),
            Self::Uniform { min, max } => valid(*min) && valid(*max),
            Self::DiscreteUniform(g) => valid(g.at(0)) && valid(g.at(g.count - 1)),
        }
    }

    pub fn draw(&self, mut rng: Sampler) -> f64 {
        match self {
            Self::Choice(c) => c.draw(rng),
            Self::Uniform { min, max } => {
                let t = rng.fraction();
                ((1. - t) * min + t * max).clamp(*min, *max)
            }
            Self::DiscreteUniform(g) => g.at(rng.index_u64(g.count)),
        }
    }

    pub fn covered_by(&self, matcher: &matching::Number<f64>) -> bool {
        use matching::Number::OneOf;
        match (self, matcher) {
            (Self::Uniform { min, max }, OneOf { .. }) if min != max => false,
            (Self::DiscreteUniform(g), OneOf { values }) => {
                g.count <= values.len() as u64 && (0..g.count).all(|i| matcher.matches(g.at(i)))
            }
            _ => self.within(|n| matcher.matches(n)),
        }
    }
}
