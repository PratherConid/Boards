//! Stored identifiers are 64-bit even on wasm32. Local array offsets are usize.
//! Preserve large IDs through JSON without rounding in JavaScript.
use serde::{Deserialize, Deserializer, Serialize, Serializer};

const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;

#[derive(Clone, Copy, Default, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Id(u64);

impl From<usize> for Id {
    fn from(index: usize) -> Self {
        Self(index as u64)
    }
}

impl Id {
    pub fn new(value: u64) -> Self {
        Self(value)
    }

    pub fn value(self) -> u64 {
        self.0
    }

    /// Validate external IDs against the collection before using them as offsets.
    pub fn checked(self, len: usize) -> Option<usize> {
        (self.0 < len as u64).then(|| self.index())
    }

    /// For IDs originating in, or already checked against, a local collection.
    pub fn index(self) -> usize {
        usize::try_from(self.0).expect("validated local ID")
    }

    pub fn offsets(ids: &[Self]) -> Vec<usize> {
        ids.iter().map(|id| id.index()).collect()
    }

    pub fn checked_offsets(ids: &[Self], len: usize) -> Option<Vec<usize>> {
        ids.iter().map(|id| id.checked(len)).collect()
    }
}

impl Serialize for Id {
    fn serialize<S: Serializer>(&self, serializer: S) -> std::result::Result<S::Ok, S::Error> {
        if self.0 <= MAX_SAFE_INTEGER {
            serializer.serialize_u64(self.0)
        } else {
            serializer.collect_str(&self.0)
        }
    }
}

impl<'de> Deserialize<'de> for Id {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> std::result::Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(untagged)]
        enum Wire {
            Number(u64),
            Decimal(String),
        }
        match Wire::deserialize(deserializer)? {
            Wire::Number(n) if n <= MAX_SAFE_INTEGER => return Ok(Self(n)),
            Wire::Decimal(s) => {
                if let Ok(n) = s.parse::<u64>() {
                    if n > MAX_SAFE_INTEGER && s == n.to_string() {
                        return Ok(Self(n));
                    }
                }
            }
            _ => {}
        }
        Err(serde::de::Error::custom("Invalid unsigned 64-bit ID"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_use_exact_json_and_checked_offsets() {
        for n in [0, 1 << 32, MAX_SAFE_INTEGER, MAX_SAFE_INTEGER + 1, u64::MAX] {
            let json = serde_json::to_string(&Id(n)).unwrap();
            assert_eq!(json.starts_with('"'), n > MAX_SAFE_INTEGER);
            assert_eq!(serde_json::from_str::<Id>(&json).unwrap(), Id(n));
        }
        assert_eq!(Id(1 << 32).checked(10), None);
        for bad in [
            "-1",
            "9007199254740992",
            r#""18446744073709551616""#,
            r#""1""#,
        ] {
            assert!(serde_json::from_str::<Id>(bad).is_err());
        }
    }
}
