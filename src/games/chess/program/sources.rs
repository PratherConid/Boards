use super::*;
use std::collections::BTreeMap;

const DEFAULTS: [&str; NAMES.len()] = [
    include_str!("../../../../public/chess_moves/base_definitions.dl"),
    include_str!("../../../../public/chess_moves/pawn.dl"),
    include_str!("../../../../public/chess_moves/knight.dl"),
    include_str!("../../../../public/chess_moves/bishop.dl"),
    include_str!("../../../../public/chess_moves/rook.dl"),
    include_str!("../../../../public/chess_moves/queen.dl"),
    include_str!("../../../../public/chess_moves/king.dl"),
    include_str!("../../../../public/chess_moves/cannon.dl"),
    include_str!("../../../../public/chess_moves/elephant.dl"),
    include_str!("../../../../public/chess_moves/horse.dl"),
    include_str!("../../../../public/chess_moves/general.dl"),
    include_str!("../../../../public/chess_moves/advisor.dl"),
    include_str!("../../../../public/chess_moves/rook.dl"), // Chariot
    include_str!("../../../../public/chess_moves/soldier.dl"),
];

pub(crate) struct Sources {
    text: BTreeMap<String, String>,
    pub custom: bool,
    pub extension: String,
}

impl Sources {
    pub fn chess(extension: Option<Value>) -> Result<Self> {
        let mut sources = Self::read(None, &NAMES[1..])?;
        if let Some(extension) = extension {
            let extra = extension.as_str().ok_or("Base Definitions must be text.")?;
            if !extra.trim().is_empty() {
                sources.extension = extra.replace("\r\n", "\n");
            }
        }
        Ok(sources)
    }

    pub fn read(input: Option<Value>, pieces: &[&str]) -> Result<Self> {
        let mut changes: BTreeMap<String, String> = match input {
            Some(v) => serde_json::from_value(v)
                .map_err(|_| "Move programs must be an object of Datalog source strings.")?,
            None => BTreeMap::new(),
        };
        let mut text = BTreeMap::new();
        let mut custom = false;
        for (i, default) in DEFAULTS.iter().enumerate() {
            let name = if i == 0 { BASE_DEFINITIONS } else { NAMES[i] };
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
        Ok(Self {
            text,
            custom,
            extension: String::new(),
        })
    }
    pub fn get(&self, name: &str) -> &str {
        &self.text[name]
    }
    pub fn record(&self) -> &BTreeMap<String, String> {
        &self.text
    }
}
