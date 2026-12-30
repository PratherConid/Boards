//! Shared predicates for individual fields. Games choose the field types,
//! validate their domains and decide which comparisons make sense.
use crate::Result;
use serde::{de::Error, Deserialize, Deserializer, Serialize};
use serde_json::Value;

/// Only objects with an explicit kind are predicates. Serde's internally
/// tagged enums also accept positional tags, so deriving directly on a
/// predicate with a literal fallback can turn the list [0] into a wildcard.
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum Predicate<T, N> {
    Any {},
    OneOf { values: Vec<T> },
    Range { min: Option<N>, max: Option<N> },
}

/// A list can be unrestricted, one row of predicates, or a choice of
/// complete rows. The predicates at each index can be choices themselves.
pub type ChoiceVec<T> = Choice<Vec<T>>;

#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Choice<T> {
    Any {},
    OneOf {
        values: Vec<T>,
    },
    #[serde(untagged)]
    Single(T),
}

impl<'de, T: Deserialize<'de>> Deserialize<'de> for Choice<T> {
    fn deserialize<D: Deserializer<'de>>(d: D) -> std::result::Result<Self, D::Error> {
        let value = Value::deserialize(d)?;
        if value.get("kind").is_none() {
            return T::deserialize(value)
                .map(Self::Single)
                .map_err(D::Error::custom);
        }
        match Predicate::<T, Value>::deserialize(value).map_err(D::Error::custom)? {
            Predicate::Any {} => Ok(Self::Any {}),
            Predicate::OneOf { values } => Ok(Self::OneOf { values }),
            Predicate::Range { .. } => Err(D::Error::custom("Only numbers can match a range.")),
        }
    }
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
#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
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

impl<'de, N: Deserialize<'de>, V: Deserialize<'de>> Deserialize<'de> for Number<N, V> {
    fn deserialize<D: Deserializer<'de>>(d: D) -> std::result::Result<Self, D::Error> {
        let value = Value::deserialize(d)?;
        if value.get("kind").is_none() {
            return V::deserialize(value)
                .map(Self::Exact)
                .map_err(D::Error::custom);
        }
        match Predicate::deserialize(value).map_err(D::Error::custom)? {
            Predicate::Any {} => Ok(Self::Any {}),
            Predicate::OneOf { values } => Ok(Self::OneOf { values }),
            Predicate::Range { min, max } => Ok(Self::Range { min, max }),
        }
    }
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

#[test]
fn singleton_zero_is_a_literal_numeric_row() {
    let row: ChoiceVec<Number<u64>> = serde_json::from_str("[0]").unwrap();
    assert!(row.matches_vec(&[0], |n, &x| n.matches(x)));
    assert!(!row.matches_vec(&[1], |n, &x| n.matches(x)));
    assert!(serde_json::from_str::<Number<u64>>("[0]").is_err());
}
