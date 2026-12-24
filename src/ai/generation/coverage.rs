//! Prove that every draw satisfies a matcher, including choices of complete
//! objects. For example, rectangles (6,6) and (8,8) do not cover (6,8).
//! Track which alternatives can accept the same draw through every field.
//! Only distinct combinations of predicates matter, not how many values
//! the source generates or how likely they are.
use super::{range::Numeric, GeneratedVec, Generator, Literal, Resolve};
use crate::{
    ai::matching::{Choice, ChoiceVec, Number},
    Result,
};
use std::convert::Infallible;

pub type Coverage = Result<Cases>;

/// Each row marks the alternatives accepting one class of generated values.
/// A subset is harder to cover in every enclosing choice or product, so
/// retaining just the minimal rows suffices. An empty row is a counterexample.
#[derive(Default)]
pub struct Cases(Vec<Vec<bool>>);

impl Cases {
    pub fn all(count: usize) -> Self {
        Self(vec![vec![true; count]])
    }

    fn insert(&mut self, row: Vec<bool>) -> Result<()> {
        if !row.contains(&true) {
            return Err(String::new());
        }
        let subset = |a: &[bool], b: &[bool]| a.iter().zip(b).all(|(&x, &y)| !x || y);
        if !self.0.iter().any(|other| subset(other, &row)) {
            self.0.retain(|other| !subset(&row, other));
            self.0.push(row);
        }
        Ok(())
    }

    pub fn observe<M>(&mut self, ms: &[&M], test: impl Fn(&M) -> bool) -> Result<()> {
        self.insert(ms.iter().map(|&m| test(m)).collect())
    }

    /// Independent draws must be covered in every combination, using a
    /// single common alternative for all fields of the enclosing object.
    pub fn and(&mut self, field: &str, other: Coverage) -> Result<()> {
        let other = other.map_err(|path| {
            if path.is_empty() || path.starts_with('[') {
                format!("{field}{path}")
            } else {
                format!("{field}.{path}")
            }
        })?;
        let mut combined = Self::default();
        for a in &self.0 {
            for b in &other.0 {
                debug_assert_eq!(a.len(), b.len());
                combined
                    .insert(a.iter().zip(b).map(|(&x, &y)| x && y).collect())
                    .map_err(|_| field.to_owned())?;
            }
        }
        *self = combined;
        Ok(())
    }

    pub fn extend(&mut self, other: Self) {
        for row in other.0 {
            self.insert(row).expect("covered case");
        }
    }
}

pub fn fields<'a, M, T>(ms: &[&'a M], field: impl Fn(&'a M) -> &'a T) -> Vec<&'a T> {
    ms.iter().map(|&m| field(m)).collect()
}

pub fn check<G: Resolve<Range = Infallible>, M>(
    g: &Generator<G>,
    m: &Choice<M>,
    test: impl Fn(&G, &[&M]) -> Coverage,
) -> Result<()> {
    choices(g.alternatives(), &[m], test)
        .map(|_| ())
        .map_err(|field| format!("Generated {field} is outside gameConfigMatcher."))
}

/// Descend through a choice and then fold each group of child alternatives
/// back into its parent. A wildcard always accepts, even if no child does.
pub fn choices<G, M>(
    templates: &[G],
    ms: &[&Choice<M>],
    test: impl Fn(&G, &[&M]) -> Coverage,
) -> Coverage {
    let mut children = vec![];
    let groups: Vec<_> = ms
        .iter()
        .map(|m| {
            m.alternatives().map(|values| {
                let start = children.len();
                children.extend(values);
                start..children.len()
            })
        })
        .collect();
    if children.is_empty() {
        return Ok(Cases::all(ms.len()));
    }
    let mut cases = Cases::default();
    for template in templates {
        let result = match test(template, &children) {
            Ok(result) => result,
            Err(path) if groups.iter().all(Option::is_some) => return Err(path),
            Err(_) => return Ok(Cases(vec![groups.iter().map(Option::is_none).collect()])),
        };
        for row in result.0 {
            cases.insert(
                groups
                    .iter()
                    .map(|group| {
                        group
                            .as_ref()
                            .is_none_or(|indices| row[indices.clone()].contains(&true))
                    })
                    .collect(),
            )?;
        }
    }
    Ok(cases)
}

/// Both sides already validated each list against the game's dimensions.
pub fn vector<G: Resolve, M>(
    g: &GeneratedVec<G>,
    ms: &[&ChoiceVec<M>],
    test: impl Fn(&G, &[&M]) -> Coverage,
) -> Coverage {
    choices(g.alternatives(), ms, |row, patterns| {
        let mut cases = Cases::all(patterns.len());
        for (i, cell) in row.iter().enumerate() {
            cases.and(&format!("[{i}]"), test(cell, &fields(patterns, |p| &p[i])))?;
        }
        Ok(cases)
    })
}

pub fn categorical<T: Literal + PartialEq>(g: &Generator<T>, ms: &[&Choice<T>]) -> Coverage {
    let mut cases = Cases::default();
    for value in g.alternatives() {
        cases.observe(ms, |m| m.matches(value))?;
    }
    Ok(cases)
}

pub fn number<N, T>(g: &Generator<T>, ms: &[&Number<N, T>]) -> Coverage
where
    N: Copy + PartialOrd,
    T: Resolve + Copy + PartialOrd + From<N> + Into<Option<N>>,
    T::Range: Numeric<T>,
{
    let mut cases = Cases::default();
    match g {
        Generator::Fixed(v) => cases.observe(ms, |m| m.matches(*v))?,
        Generator::WeightedChoice { values, .. } => {
            for &v in values {
                cases.observe(ms, |m| m.matches(v))?;
            }
        }
        Generator::Range(r) => {
            return partition(ms, r.bounds().0, |x, strict| r.first(x, strict));
        }
    }
    Ok(cases)
}

/// A numeric predicate changes only at its endpoints. Visit the first
/// attainable value in each region, even for a very large stepped range.
pub fn partition<N, T>(
    ms: &[&Number<N, T>],
    low: T,
    first: impl Fn(T, bool) -> Option<T>,
) -> Coverage
where
    N: Copy + PartialOrd,
    T: Copy + PartialEq + From<N> + Into<Option<N>>,
{
    let mut cases = Cases::default();
    cases.observe(ms, |m| m.matches(low))?;
    let mut boundary = |x: T, strict: bool| -> Result<()> {
        if x.into().is_some() {
            if let Some(v) = first(x, strict) {
                cases.observe(ms, |m| m.matches(v))?;
            }
        }
        Ok(())
    };
    for &m in ms {
        match m {
            Number::Any {} => {}
            Number::Range { min, max } => {
                if let Some(x) = min {
                    boundary((*x).into(), false)?;
                }
                if let Some(x) = max {
                    boundary((*x).into(), true)?;
                }
            }
            Number::Exact(x) => {
                boundary(*x, false)?;
                boundary(*x, true)?;
            }
            Number::OneOf { values } => {
                for &v in values {
                    boundary(v, false)?;
                    boundary(v, true)?;
                }
            }
        }
    }
    Ok(cases)
}
