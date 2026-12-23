//! Numeric domains support exact validation without sampling. A list of
//! permitted values can have holes, so checking only its endpoints won't do.
use super::{Generator, Interval, Resolve};
use crate::{ai::matching::Number, game::Sampler, Result};
use bigdecimal::{BigDecimal, ToPrimitive};

pub trait Numeric<T>: Interval<T> {
    fn bounds(&self) -> (T, T);
    fn contained_in(&self, allowed: &[T]) -> bool;
}

impl<T: Resolve + Copy + PartialOrd> Generator<T>
where
    T::Range: Numeric<T>,
{
    pub fn bounds(&self) -> (T, T) {
        match self {
            Self::Fixed(v) => (*v, *v),
            Self::WeightedChoice { values, .. } => {
                let mut lo = values[0];
                let mut hi = lo;
                for &v in &values[1..] {
                    if v < lo {
                        lo = v;
                    }
                    if v > hi {
                        hi = v;
                    }
                }
                (lo, hi)
            }
            Self::Range(range) => range.bounds(),
        }
    }

    /// The caller supplies a contiguous domain. Check every explicit choice
    /// individually, including null for a nullable field.
    pub fn within(&self, test: impl Fn(T) -> bool) -> bool {
        match self {
            Self::Fixed(v) => test(*v),
            Self::WeightedChoice { values, .. } => values.iter().copied().all(test),
            Self::Range(range) => {
                let (lo, hi) = range.bounds();
                test(lo) && test(hi)
            }
        }
    }

    pub fn covered_by<N: Copy + PartialOrd>(&self, matcher: &Number<N, T>) -> bool
    where
        T: Into<Option<N>>,
    {
        match (self, matcher) {
            (Self::Range(r), Number::OneOf { values }) => r.contained_in(values),
            _ => self.within(|n| matcher.matches(n)),
        }
    }
}

/// Integer ranges never round through a floating-point value. Optional
/// integers can include null in a list, never in the progression itself.
pub struct Steps {
    min: i128,
    step: i128,
    count: u64,
}

/// Use a wider signed type for arithmetic on both signed piece codes and
/// unsigned IDs. Every sampled point lies between the two typed endpoints.
pub trait Integer: Copy + PartialEq {
    fn number(self) -> Option<i128>;
    fn from_number(n: i128) -> Self;
}

impl Integer for u64 {
    fn number(self) -> Option<i128> {
        Some(self.into())
    }
    fn from_number(n: i128) -> Self {
        n as Self
    }
}

impl Integer for i8 {
    fn number(self) -> Option<i128> {
        Some(self.into())
    }
    fn from_number(n: i128) -> Self {
        n as Self
    }
}

impl Integer for Option<u64> {
    fn number(self) -> Option<i128> {
        self.map(i128::from)
    }
    fn from_number(n: i128) -> Self {
        Some(n as u64)
    }
}

impl Steps {
    fn at<T: Integer>(&self, i: u64) -> T {
        T::from_number(self.min + self.step * i128::from(i))
    }
}

impl<T: Integer> Interval<T> for Steps {
    fn discrete(min: T, max: T, step: T) -> Result<Self> {
        let (Some(min), Some(max), Some(step)) = (min.number(), max.number(), step.number()) else {
            return Err("A discreteUniform interval needs finite numbers.".into());
        };
        if min > max || step <= 0 {
            return Err("A discreteUniform generator needs min <= max and a positive step.".into());
        }
        let count = u64::try_from((max - min) / step + 1)
            .map_err(|_| "Too many discreteUniform values for a 64-bit draw.")?;
        Ok(Self { min, step, count })
    }

    fn sample(&self, mut rng: Sampler) -> T {
        self.at(rng.index_u64(self.count))
    }
}

impl<T: Integer> Numeric<T> for Steps {
    fn bounds(&self) -> (T, T) {
        (self.at(0), self.at(self.count - 1))
    }

    fn contained_in(&self, allowed: &[T]) -> bool {
        self.count <= allowed.len() as u64 && (0..self.count).all(|i| allowed.contains(&self.at(i)))
    }
}

impl<T: Integer + Resolve<Range = Steps>> Generator<T> {
    /// Enumerate only bounded domains such as IDs and piece codes.
    pub fn values(&self) -> impl Iterator<Item = T> + Clone + '_ {
        let count = match self {
            Self::Fixed(_) => 1,
            Self::WeightedChoice { values, .. } => values.len() as u64,
            Self::Range(r) => r.count,
        };
        (0..count).map(|i| match self {
            Self::Fixed(v) => *v,
            Self::WeightedChoice { values, .. } => values[i as usize],
            Self::Range(r) => r.at(i),
        })
    }
}

pub enum RealRange {
    Uniform {
        min: f64,
        max: f64,
    },
    Discrete {
        min: BigDecimal,
        step: BigDecimal,
        count: u64,
    },
}

// Preserve decimal steps exactly up to the final conversion, e.g. the
// fourth value starting at 0 with step 0.1 must match 0.3.
fn point(min: &BigDecimal, step: &BigDecimal, i: u64) -> f64 {
    (min + step * i).to_f64().expect("bounded decimal")
}

impl Interval<f64> for RealRange {
    fn uniform(min: f64, max: f64) -> Result<Self> {
        if min > max {
            return Err("A uniform generator needs min <= max.".into());
        }
        Ok(Self::Uniform { min, max })
    }

    fn discrete(min: f64, max: f64, step: f64) -> Result<Self> {
        if min > max || step <= 0. {
            return Err("A discreteUniform generator needs min <= max and a positive step.".into());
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
        Ok(Self::Discrete { min, step, count })
    }

    fn sample(&self, mut rng: Sampler) -> f64 {
        match self {
            Self::Uniform { min, max } => {
                let t = rng.fraction();
                ((1. - t) * min + t * max).clamp(*min, *max)
            }
            Self::Discrete { min, step, count } => point(min, step, rng.index_u64(*count)),
        }
    }
}

impl Generator<f64> {
    /// Check every distinct result of rounding a monotone continuous
    /// expression to an integer. A discrete range can skip integers or
    /// have many steps that round to the same value.
    pub fn all_rounded(&self, project: impl Fn(f64) -> u64, accepts: impl Fn(u64) -> bool) -> bool {
        match self {
            Self::Range(RealRange::Uniform { min, max }) => {
                (project(*min)..=project(*max)).all(accepts)
            }
            Self::Range(RealRange::Discrete { min, step, count }) => {
                // Whole spans that round to a single value need one check,
                // even when the generator has trillions of tiny steps.
                fn check(
                    lo: u64,
                    hi: u64,
                    at: &impl Fn(u64) -> u64,
                    ok: &impl Fn(u64) -> bool,
                ) -> bool {
                    let first = at(lo);
                    if first == at(hi) {
                        return ok(first);
                    }
                    let mid = lo + (hi - lo) / 2;
                    check(lo, mid, at, ok) && check(mid + 1, hi, at, ok)
                }
                check(0, count - 1, &|i| project(point(min, step, i)), &accepts)
            }
            _ => self.within(|v| accepts(project(v))),
        }
    }
}

impl Numeric<f64> for RealRange {
    fn bounds(&self) -> (f64, f64) {
        match self {
            Self::Uniform { min, max } => (*min, *max),
            Self::Discrete { min, step, count } => {
                (point(min, step, 0), point(min, step, count - 1))
            }
        }
    }

    fn contained_in(&self, allowed: &[f64]) -> bool {
        match self {
            Self::Uniform { min, max } => min == max && allowed.contains(min),
            Self::Discrete { min, step, count } => {
                *count <= allowed.len() as u64
                    && (0..*count).all(|i| allowed.contains(&point(min, step, i)))
            }
        }
    }
}
