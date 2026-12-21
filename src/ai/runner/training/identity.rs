//! Report the first differing field when comparing settings or metadata.
use super::Result;
use serde_json::Value;

pub fn compare(a: &Value, b: &Value, field: &str) -> Result<()> {
    if a == b {
        return Ok(());
    }
    match (a, b) {
        (Value::Object(left), Value::Object(right)) => {
            for key in left
                .keys()
                .chain(right.keys().filter(|k| !left.contains_key(*k)))
            {
                let path = format!("{field}.{key}");
                let (Some(x), Some(y)) = (left.get(key), right.get(key)) else {
                    return Err(format!("Field changed at {path}.").into());
                };
                compare(x, y, &path)?;
            }
        }
        (Value::Array(left), Value::Array(right)) if left.len() == right.len() => {
            for (i, (x, y)) in left.iter().zip(right).enumerate() {
                compare(x, y, &format!("{field}[{i}]"))?;
            }
        }
        _ => return Err(format!("Mismatch at {field}. Saved {a}, requested {b}.").into()),
    }
    Ok(())
}
