use super::*;
use std::collections::BTreeMap;

const DEFAULTS: [&str; 7] = [
    include_str!("../../../../public/chess_moves/move_independent.dl"),
    include_str!("../../../../public/chess_moves/pawn.dl"),
    include_str!("../../../../public/chess_moves/knight.dl"),
    include_str!("../../../../public/chess_moves/bishop.dl"),
    include_str!("../../../../public/chess_moves/rook.dl"),
    include_str!("../../../../public/chess_moves/queen.dl"),
    include_str!("../../../../public/chess_moves/king.dl"),
];

pub(crate) struct Sources {
    text: BTreeMap<String, String>,
    pub custom: bool,
}

impl Sources {
    pub fn read(input: Option<Value>, pieces: &[&str]) -> Result<Self> {
        let mut changes: BTreeMap<String, String> = match input {
            Some(v) => serde_json::from_value(v)
                .map_err(|_| "Move programs must be an object of Datalog source strings.")?,
            None => BTreeMap::new(),
        };
        let mut text = BTreeMap::new();
        let mut custom = false;
        for (i, default) in DEFAULTS.iter().enumerate() {
            let name = if i == 0 { MOVE_INDEPENDENT } else { NAMES[i] };
            if i != 0 && !pieces.contains(&name) {
                continue;
            }
            let standard = default.replace("\r\n", "\n");
            let source = changes
                .remove(name)
                .map(|s| s.replace("\r\n", "\n"))
                .unwrap_or_else(|| standard.clone());
            custom |= standard != source;
            text.insert(name.into(), source);
        }
        if let Some(name) = changes.keys().next() {
            return Err(format!("Unknown move program {name}."));
        }
        Ok(Self { text, custom })
    }
    pub fn get(&self, name: &str) -> &str {
        &self.text[name]
    }
    pub fn record(&self) -> Value {
        json!(self.text)
    }
}
