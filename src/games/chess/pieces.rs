//! Per-game piece kinds. The first six codes stay fixed for special chess rules.
use super::*;
use serde::{Deserialize, Serialize};

// One alphabet for every opening, including mixed armies. T is the chariot.
const LETTERS: &str = " PNBRQKCEHGATS";
const _: () = assert!(LETTERS.len() == NAMES.len());

pub(super) fn royal(piece: i8) -> bool {
    matches!(piece.abs(), KING | GENERAL)
}

/// Only the original six types follow orthodox chess material rules.
pub(super) fn orthodox(piece: i8) -> bool {
    piece.abs() <= KING
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct CustomPiece {
    pub name: String,
    pub symbol: char,
    pub program: String,
}

#[derive(Default)]
pub(super) struct Pieces {
    pub custom: Vec<CustomPiece>,
}

impl Pieces {
    pub fn read(value: Option<Value>) -> Result<Self> {
        let Some(value) = value else {
            return Ok(Self::default());
        };
        let mut custom: Vec<CustomPiece> = serde_json::from_value(value).map_err(|_| {
            "Each custom piece needs a name, a single letter and a Datalog program."
        })?;
        let mut names = std::collections::HashSet::new();
        let mut symbols = std::collections::HashSet::new();
        for piece in &mut custom {
            piece.name = piece.name.trim().to_ascii_lowercase();
            let name = piece.name.as_str();
            if !name.starts_with(|c: char| c.is_ascii_lowercase())
                || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
            {
                return Err(
                    "Start the piece name with a letter and use only A–Z, digits and underscores."
                        .into(),
                );
            }
            if NAMES.contains(&name)
                || matches!(
                    name,
                    "white" | "black" | "not" | "different" | "base_definitions"
                )
                || !names.insert(name.to_owned())
            {
                return Err(format!(
                    "The piece name “{name}” is already in use or reserved."
                ));
            }
            piece.symbol.make_ascii_uppercase();
            if !piece.symbol.is_ascii_uppercase() {
                return Err("Use a single letter A–Z for the piece symbol.".into());
            }
            if LETTERS.contains(piece.symbol) || !symbols.insert(piece.symbol) {
                return Err(format!(
                    "The piece symbol {} is already in use.",
                    piece.symbol
                ));
            }
        }
        Ok(Self { custom })
    }

    pub fn names(&self) -> impl Iterator<Item = (i8, &str)> {
        NAMES
            .iter()
            .copied()
            .chain(self.custom.iter().map(|p| p.name.as_str()))
            .enumerate()
            .skip(1)
            .map(|(index, name)| (index as i8, name))
    }

    pub fn custom_piece(&self, kind: i8) -> Option<&CustomPiece> {
        let index = (kind.unsigned_abs() as usize).checked_sub(NAMES.len())?;
        self.custom.get(index)
    }

    pub fn name(&self, kind: i8) -> &str {
        match self.custom_piece(kind) {
            Some(piece) => &piece.name,
            None => NAMES[kind.unsigned_abs() as usize],
        }
    }

    pub fn kind(&self, letter: char) -> Result<i8> {
        let upper = letter.to_ascii_uppercase();
        let index = LETTERS
            .find(upper)
            .filter(|&i| i > 0)
            .or_else(|| {
                self.custom
                    .iter()
                    .position(|p| p.symbol == upper)
                    .map(|i| NAMES.len() + i)
            })
            .ok_or_else(|| format!("Unknown piece symbol '{letter}'."))?;
        Ok(if letter.is_ascii_uppercase() {
            index as i8
        } else {
            -(index as i8)
        })
    }

    pub fn symbols(&self) -> std::collections::BTreeMap<&str, char> {
        self.names()
            .map(|(kind, name)| (name, self.symbol(kind)))
            .collect()
    }

    pub fn symbol(&self, kind: i8) -> char {
        let letter = match self.custom_piece(kind) {
            Some(piece) => piece.symbol,
            None => LETTERS.as_bytes()[kind.unsigned_abs() as usize] as char,
        };
        if kind < 0 {
            letter.to_ascii_lowercase()
        } else {
            letter
        }
    }
}
