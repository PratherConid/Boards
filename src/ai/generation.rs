//! Typed templates for fresh games. A choice at a container selects one
//! template. Only then do the fields of the selected template draw.
pub mod coverage;
mod range;
pub use range::first_index;

use crate::{game::Sampler, sampling::WeightedIndex, Result};
use range::{RealRange, Steps};
use serde::{de::DeserializeOwned, Deserialize, Deserializer, Serialize, Serializer};
use serde_json::Value;
use std::{convert::Infallible, fmt::Write};

/// Each field or array element owns a stream. A fixed container and its
/// shorthand have identical paths. Only random nodes request a sampler.
pub struct Draw<'a> {
    stream: &'a dyn Fn(&str) -> Sampler,
    path: String,
}

impl<'a> Draw<'a> {
    pub fn new(stream: &'a dyn Fn(&str) -> Sampler) -> Self {
        Self {
            stream,
            path: String::new(),
        }
    }

    pub fn field<T: Resolve>(&mut self, name: &str, value: &T) -> T::Output {
        let start = self.path.len();
        if start != 0 {
            self.path.push('.');
        }
        self.path.push_str(name);
        let result = value.resolve(self);
        self.path.truncate(start);
        result
    }

    fn sampler(&self) -> Sampler {
        (self.stream)(&self.path)
    }
}

/// A game supplies a typed template for each compound field. Only numeric
/// types support intervals. Other templates use Infallible for Range.
pub trait Resolve: Sized {
    type Output;
    type Range: Interval<Self>;

    fn resolve(&self, draw: &mut Draw<'_>) -> Self::Output;
}

pub trait Interval<T>: Sized {
    fn discrete(_: T, _: T, _: T) -> Result<Self> {
        Err("This field only supports fixed and weightedChoice.".into())
    }

    fn uniform(_: T, _: T) -> Result<Self> {
        Err("Only real numbers support continuous uniform sampling.".into())
    }

    fn sample(&self, rng: Sampler) -> T;
}

impl<T> Interval<T> for Infallible {
    fn sample(&self, _: Sampler) -> T {
        match *self {}
    }
}

/// The elements of a generated vector can themselves be generators.
pub type GeneratedVec<T> = Generator<Vec<T>>;

pub enum Generator<T: Resolve> {
    Fixed(T),
    WeightedChoice {
        values: Vec<T>,
        weights: WeightedIndex,
    },
    Range(T::Range),
}

impl<T: Resolve + Default> Default for Generator<T> {
    fn default() -> Self {
        Self::Fixed(T::default())
    }
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum Spec<T = Value> {
    Fixed { value: T },
    WeightedChoice { values: Vec<T>, weights: Vec<u64> },
    DiscreteUniform { min: T, max: T, step: T },
    Uniform { min: T, max: T },
}

/// Edit a compound field before saving a generator declaration. Preserve
/// the selected form and weights. Normal typed parsing still validates it.
pub(crate) fn templates_mut(value: &mut Value) -> Result<&mut [Value]> {
    match value["kind"].as_str() {
        None => Ok(std::slice::from_mut(value)),
        Some("fixed") => Ok(std::slice::from_mut(&mut value["value"])),
        Some("weightedChoice") => value["values"]
            .as_array_mut()
            .map(Vec::as_mut_slice)
            .ok_or_else(|| "Expected weightedChoice values.".into()),
        _ => Err("Expected a fixed object or weightedChoice.".into()),
    }
}

impl<T: Resolve> Generator<T> {
    pub fn read(value: Value) -> Result<Self>
    where
        T: DeserializeOwned,
    {
        Self::read_with(value, |v| {
            serde_json::from_value(v).map_err(|e| e.to_string())
        })
    }

    pub fn read_with(value: Value, parse: impl Fn(Value) -> Result<T>) -> Result<Self> {
        // Only typed generator positions reserve the tag. A literal array
        // or object still deserializes its children through their own types.
        if value.get("kind").is_none() {
            return parse(value).map(Self::Fixed);
        }
        match serde_json::from_value::<Spec>(value).map_err(|e| e.to_string())? {
            Spec::Fixed { value } => parse(value).map(Self::Fixed),
            Spec::WeightedChoice { values, weights } => {
                if values.len() != weights.len() {
                    return Err("Give each value exactly one weight.".into());
                }
                let weights = WeightedIndex::new(weights)?;
                let values = values.into_iter().map(parse).collect::<Result<_>>()?;
                Ok(Self::WeightedChoice { values, weights })
            }
            Spec::DiscreteUniform { min, max, step } => {
                T::Range::discrete(parse(min)?, parse(max)?, parse(step)?).map(Self::Range)
            }
            Spec::Uniform { min, max } => {
                T::Range::uniform(parse(min)?, parse(max)?).map(Self::Range)
            }
        }
    }
}

impl<'de, T: Resolve + DeserializeOwned> Deserialize<'de> for Generator<T> {
    fn deserialize<D: Deserializer<'de>>(d: D) -> std::result::Result<Self, D::Error> {
        Self::read(Value::deserialize(d)?).map_err(serde::de::Error::custom)
    }
}

impl<T: Resolve<Range = Infallible>> Generator<T> {
    /// The CLI shorthand for a list of equally likely alternatives.
    pub fn equally_likely(mut values: Vec<T>) -> Result<Self> {
        if values.len() == 1 {
            return Ok(Self::Fixed(values.pop().unwrap()));
        }
        let weights = WeightedIndex::new(std::iter::repeat_n(1, values.len()))?;
        Ok(Self::WeightedChoice { values, weights })
    }

    /// Inspect all alternatives for a structural or categorical field.
    pub fn alternatives(&self) -> &[T] {
        match self {
            Self::Fixed(value) => std::slice::from_ref(value),
            Self::WeightedChoice { values, .. } => values,
            Self::Range(never) => match *never {},
        }
    }

    pub fn alternatives_mut(&mut self) -> &mut [T] {
        match self {
            Self::Fixed(value) => std::slice::from_mut(value),
            Self::WeightedChoice { values, .. } => values,
            Self::Range(never) => match *never {},
        }
    }

    /// Draw a stable index into prepared alternatives without cloning a
    /// template or preparing it again for each game.
    pub fn indices(&self) -> Generator<usize> {
        match self {
            Self::Fixed(_) => Generator::Fixed(0),
            Self::WeightedChoice { values, weights } => Generator::WeightedChoice {
                values: (0..values.len()).collect(),
                weights: weights.clone(),
            },
            Self::Range(never) => match *never {},
        }
    }
}

impl<T: Resolve<Range = Infallible> + Serialize> Serialize for Generator<T> {
    fn serialize<S: Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        match self {
            Self::Fixed(value) => value.serialize(s),
            Self::WeightedChoice { values, weights } => Spec::WeightedChoice {
                values: values.iter().collect(),
                weights: weights.weights().collect(),
            }
            .serialize(s),
            Self::Range(never) => match *never {},
        }
    }
}

impl<T: Resolve> Resolve for Generator<T> {
    type Output = T::Output;
    type Range = Infallible;

    fn resolve(&self, draw: &mut Draw<'_>) -> Self::Output {
        match self {
            Self::Fixed(value) => value.resolve(draw),
            Self::WeightedChoice { values, weights } => {
                values[weights.draw(&mut draw.sampler())].resolve(draw)
            }
            Self::Range(range) => range.sample(draw.sampler()).resolve(draw),
        }
    }
}

impl<T: Resolve> Resolve for Vec<T> {
    type Output = Vec<T::Output>;
    type Range = Infallible;

    fn resolve(&self, draw: &mut Draw<'_>) -> Self::Output {
        let start = draw.path.len();
        self.iter()
            .enumerate()
            .map(|(i, value)| {
                write!(draw.path, "[{i}]").unwrap();
                let result = value.resolve(draw);
                draw.path.truncate(start);
                result
            })
            .collect()
    }
}

/// Categorical fields resolve directly to a value of their game-defined type.
pub trait Literal: Clone {}

impl<T: Literal> Resolve for T {
    type Output = Self;
    type Range = Infallible;
    fn resolve(&self, _: &mut Draw<'_>) -> Self {
        self.clone()
    }
}

impl Literal for bool {}
impl Literal for char {}
impl Literal for String {}
impl Literal for usize {}

macro_rules! scalar {
    ($t:ty, $range:ty) => {
        impl Resolve for $t {
            type Output = Self;
            type Range = $range;
            fn resolve(&self, _: &mut Draw<'_>) -> Self {
                *self
            }
        }
    };
}

scalar!(i8, Steps);
scalar!(u64, Steps);
scalar!(Option<u64>, Steps);
scalar!(f64, RealRange);
