//! Shared predicates for individual fields. Games choose the field types,
//! validate their domains and decide which comparisons make sense.
use crate::Result;
use serde::{Deserialize, Serialize};

#[derive(Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Choice<T> {
    Any {},
    OneOf { values: Vec<T> },
}

impl<T: PartialEq> Choice<T> {
    pub fn matches(&self, value: &T) -> bool {
        match self {
            Self::Any {} => true,
            Self::OneOf { values } => values.contains(value),
        }
    }

    pub fn validate(
        &mut self,
        name: &str,
        mut check: impl FnMut(&mut T) -> Result<()>,
    ) -> Result<()> {
        if let Self::OneOf { values } = self {
            if values.is_empty() {
                return Err(format!("{name} needs at least one allowed value."));
            }
            for value in values {
                check(value)?;
            }
        }
        Ok(())
    }
}

/// V is the value accepted in an explicit list. It can be Option<N> for a
/// nullable limit. A range always compares numbers, so it never admits null.
#[derive(Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Number<N, V = N> {
    Any {},
    OneOf {
        values: Vec<V>,
    },
    Range {
        #[serde(skip_serializing_if = "Option::is_none")]
        min: Option<N>,
        #[serde(skip_serializing_if = "Option::is_none")]
        max: Option<N>,
    },
}

impl<N: Copy + PartialOrd, V: Copy + PartialEq + Into<Option<N>>> Number<N, V> {
    pub fn matches(&self, value: V) -> bool {
        match self {
            Self::Any {} => true,
            Self::OneOf { values } => values.contains(&value),
            Self::Range { min, max } => value
                .into()
                .is_some_and(|n| min.is_none_or(|lo| n >= lo) && max.is_none_or(|hi| n <= hi)),
        }
    }

    pub fn validate(&self, name: &str, valid: impl Fn(N) -> bool) -> Result<()> {
        let ok = match self {
            Self::Any {} => true,
            Self::OneOf { values } => {
                !values.is_empty() && values.iter().all(|&v| v.into().is_none_or(&valid))
            }
            Self::Range { min, max } => {
                (min.is_some() || max.is_some())
                    && min.is_none_or(&valid)
                    && max.is_none_or(valid)
                    && min.zip(*max).is_none_or(|(a, b)| a <= b)
            }
        };
        if !ok {
            return Err(format!("Invalid {name} matcher. Supply a nonempty list or an ordered range of valid values."));
        }
        Ok(())
    }
}
