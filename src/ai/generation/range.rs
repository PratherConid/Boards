//! Numeric domains support exact validation without sampling. A list of
//! permitted values can have holes, so checking only its endpoints won't do.
use super::{Generator, Interval, Resolve};
use crate::{game::Sampler, Result};
use bigdecimal::{BigDecimal, ToPrimitive};

pub trait Numeric<T>: Interval<T> {
    fn bounds(&self) -> (T, T);
    /// First value at or above the threshold, or strictly above it.
    fn first(&self, threshold: T, strict: bool) -> Option<T>;
}

/// Binary search a monotone predicate over a potentially 64-bit domain.
pub fn first_index(mut lo: u64, mut hi: u64, ok: impl Fn(u64) -> bool) -> Option<u64> {
    if lo > hi || !ok(hi) {
        return None;
    }
    while lo < hi {
        let mid = lo + (hi - lo) / 2;
        if ok(mid) {
            hi = mid;
        } else {
            lo = mid + 1;
        }
    }
    Some(lo)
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

    pub fn first_at_least(&self, x: T) -> Option<T> {
        match self {
            Self::Fixed(v) => (*v >= x).then_some(*v),
            Self::WeightedChoice { values, .. } => values
                .iter()
                .copied()
                .filter(|&v| v >= x)
                .reduce(|a, b| if a < b { a } else { b }),
            Self::Range(r) => r.first(x, false),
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
pub trait Integer: Copy + PartialOrd {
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

    fn first(&self, x: T, strict: bool) -> Option<T> {
        first_index(0, self.count - 1, |i| {
            let v = self.at::<T>(i);
            v > x || (!strict && v == x)
        })
        .map(|i| self.at(i))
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

impl RealRange {
    /// Find the first rounded value at or above a threshold under a
    /// nondecreasing projection. For a stepped range also return the
    /// preceding input, the next candidate if the projection increases.
    pub fn first_rounded(
        &self,
        threshold: u64,
        project: impl Fn(f64) -> u64,
    ) -> Option<(u64, Option<f64>)> {
        match self {
            Self::Uniform { min, max } => {
                (project(*max) >= threshold).then(|| (threshold.max(project(*min)), None))
            }
            Self::Discrete { min, step, count } => {
                let at = |i| point(min, step, i);
                let i = first_index(0, count - 1, |i| project(at(i)) >= threshold)?;
                Some((project(at(i)), i.checked_sub(1).map(at)))
            }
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

    fn first(&self, x: f64, strict: bool) -> Option<f64> {
        let low = if strict { x.next_up() } else { x };
        match self {
            Self::Uniform { min, max } => (low <= *max).then(|| low.max(*min)),
            Self::Discrete { min, step, count } => {
                let at = |i| point(min, step, i);
                first_index(0, count - 1, |i| at(i) >= low).map(at)
            }
        }
    }
}
