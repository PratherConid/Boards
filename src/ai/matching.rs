//! Shared predicates for individual fields. Games choose the field types,
//! validate their domains and decide which comparisons make sense.
use crate::Result;
use serde::{Deserialize, Serialize};

/// A list can be unrestricted, one row of predicates, or a choice of
/// complete rows. The predicates at each index can be choices themselves.
pub type ChoiceVec<T> = Choice<Vec<T>>;

#[derive(Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Choice<T> {
    Any {},
    OneOf {
        values: Vec<T>,
    },
    #[serde(untagged)]
    Single(T),
}

impl<T> Choice<T> {
    /// None means the entire field is unrestricted.
    pub fn alternatives(&self) -> Option<&[T]> {
        match self {
            Self::Any {} => None,
            Self::OneOf { values } => Some(values),
            Self::Single(value) => Some(std::slice::from_ref(value)),
        }
    }

    pub fn accepts(&self, test: impl FnMut(&T) -> bool) -> bool {
        self.alternatives()
            .is_none_or(|values| values.iter().any(test))
    }

    pub fn matches(&self, value: &T) -> bool
    where
        T: PartialEq,
    {
        self.accepts(|v| v == value)
    }

    pub fn validate(
        &mut self,
        name: &str,
        mut check: impl FnMut(&mut T) -> Result<()>,
    ) -> Result<()> {
        match self {
            Self::Any {} => Ok(()),
            Self::Single(value) => check(value),
            Self::OneOf { values } if values.is_empty() => {
                Err(format!("{name} needs at least one allowed value."))
            }
            Self::OneOf { values } => values.iter_mut().try_for_each(check),
        }
    }
}

impl<T> ChoiceVec<T> {
    pub fn matches_vec<V>(&self, values: &[V], test: impl Fn(&T, &V) -> bool) -> bool {
        self.accepts(|row| {
            row.len() == values.len() && row.iter().zip(values).all(|(m, v)| test(m, v))
        })
    }

    pub fn validate_vec(
        &mut self,
        name: &str,
        len: usize,
        mut check: impl FnMut(&mut T) -> Result<()>,
    ) -> Result<()> {
        self.validate(name, |row| {
            if row.len() != len {
                return Err(format!(
                    "Expected {len} entries for {name} in every alternative."
                ));
            }
            row.iter_mut().try_for_each(&mut check)
        })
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
    #[serde(untagged)]
    Exact(V),
}

impl<N: Copy + PartialOrd, V: Copy + PartialEq + Into<Option<N>>> Number<N, V> {
    pub fn matches(&self, value: V) -> bool {
        match self {
            Self::Any {} => true,
            Self::Exact(v) => *v == value,
            Self::OneOf { values } => values.contains(&value),
            Self::Range { min, max } => value
                .into()
                .is_some_and(|n| min.is_none_or(|lo| n >= lo) && max.is_none_or(|hi| n <= hi)),
        }
    }

    pub fn validate(&self, name: &str, valid: impl Fn(N) -> bool) -> Result<()> {
        let ok = match self {
            Self::Any {} => true,
            Self::Exact(value) => (*value).into().is_none_or(&valid),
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
