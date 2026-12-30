use crate::{Id, Info, Result};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Serialize)]
#[cfg_attr(feature = "view-types", derive(ts_rs::TS))]
pub struct MoveOption {
    pub id: String,
    pub label: String,
}
impl MoveOption {
    pub fn new(id: impl Into<String>, label: impl Into<String>) -> Self {
        Self {
            id: id.into(),
            label: label.into(),
        }
    }
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord, Debug)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub enum Selection {
    Vertex { id: Id },
    Vertices { ids: Vec<Id> },
    Option { id: String },
}
pub fn vertex(id: usize) -> Selection {
    Selection::Vertex { id: id.into() }
}
pub fn vertices(ids: &[usize]) -> Selection {
    Selection::Vertices {
        ids: ids.iter().copied().map(Id::from).collect(),
    }
}
pub fn option(id: &str) -> Selection {
    Selection::Option { id: id.into() }
}

#[derive(Clone, Default, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord, Debug)]
#[serde(deny_unknown_fields)]
pub struct Move {
    pub fields: BTreeMap<String, Selection>,
}

impl Move {
    pub fn actions(&self, info: &Info, order: &[&str]) -> Result<Vec<usize>> {
        let mut actions = vec![];
        for key in order {
            match self.fields.get(*key) {
                Some(Selection::Vertex { id }) => {
                    actions.push(id.checked(info.board.len()).ok_or("Invalid vertex ID.")?)
                }
                Some(Selection::Vertices { ids }) => {
                    for id in ids {
                        actions.push(id.checked(info.board.len()).ok_or("Invalid vertex ID.")?);
                    }
                }
                Some(Selection::Option { id }) => {
                    actions.push(info.action(id).ok_or("That move is illegal.")?)
                }
                None => {}
            }
        }
        Ok(actions)
    }
}

#[derive(Clone, Serialize, Debug)]
#[cfg_attr(feature = "view-types", derive(ts_rs::TS), ts(rename = "MoveChoice"))]
pub struct Choice {
    #[cfg_attr(feature = "view-types", ts(type = "Move"))]
    pub r#move: Move,
    pub label: String,
    #[cfg_attr(feature = "view-types", ts(as = "Vec<usize>"))]
    pub selections: Vec<Id>,
}
impl Choice {
    pub fn offsets(&self) -> Vec<usize> {
        Id::offsets(&self.selections)
    }
    pub fn new<const N: usize>(
        actions: &[usize],
        label: impl Into<String>,
        fields: [(&str, Selection); N],
    ) -> Self {
        Self {
            r#move: Move {
                fields: fields.into_iter().map(|(k, v)| (k.into(), v)).collect(),
            },
            label: label.into(),
            selections: actions.iter().copied().map(Id::from).collect(),
        }
    }
    pub fn at(i: usize, label: impl Into<String>) -> Self {
        Self::new(&[i], label, [("at", vertex(i))])
    }
    pub fn pass() -> Self {
        Self::new(&[], "Pass", [])
    }
}

#[derive(Serialize)]
#[cfg_attr(feature = "view-types", derive(ts_rs::TS))]
struct ActionOption<'a> {
    #[serde(flatten)]
    option: &'a MoveOption,
    action: usize,
}

#[derive(Serialize)]
#[cfg_attr(feature = "view-types", derive(ts_rs::TS))]
#[serde(rename_all = "lowercase")]
enum FinishKind {
    Move,
    Pass,
}

#[derive(Serialize)]
#[cfg_attr(feature = "view-types", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct ActionView<'a> {
    vertices: Vec<usize>,
    options: Vec<ActionOption<'a>>,
    finish: usize,
    /// What Finish submits at this prefix, or null when it is unavailable.
    finish_kind: Option<FinishKind>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "view-types", ts(optional))]
    hint: Option<String>,
}

/// Legal actions for one prefix. Finish competes with other legal actions.
/// A simulated turn can start with just one action.
pub struct ActionPoint {
    pub prefix: Vec<usize>,
    pub legal: Vec<usize>,
}

/// Only genuine choices are returned to a player.
pub enum MoveInput {
    Select(ActionPoint),
    Complete(Choice),
}

#[derive(Default)]
pub struct Draft {
    pub next: Vec<usize>,
    pub complete: Option<Choice>,
    pub hint: Option<String>,
}
impl Draft {
    pub fn hint(mut self, s: &str) -> Self {
        self.hint = Some(s.into());
        self
    }
    pub fn next(next: Vec<usize>) -> Self {
        Self {
            next,
            ..Self::default()
        }
    }
    pub fn done(choice: Choice) -> Self {
        Self {
            complete: Some(choice),
            ..Self::default()
        }
    }
    /// Flatten the next selections and optional Finish into the action
    /// order shared by search, saved policy probabilities and replay.
    pub fn into_actions(mut self, info: &Info) -> (Vec<usize>, Option<Choice>) {
        if self.complete.is_some() {
            self.next.push(info.finish());
        }
        (self.next, self.complete)
    }

    pub fn into_view(mut self, info: &Info) -> ActionView<'_> {
        let count = info.board.len();
        let options = info
            .palette
            .iter()
            .enumerate()
            .filter_map(|(i, option)| {
                let action = count + i;
                self.next
                    .contains(&action)
                    .then_some(ActionOption { option, action })
            })
            .collect();
        self.next.retain(|&action| action < count);
        let finish_kind = self.complete.map(|choice| {
            // The empty structured move is reserved for a pass.
            if choice.r#move.fields.is_empty() {
                FinishKind::Pass
            } else {
                FinishKind::Move
            }
        });
        ActionView {
            vertices: self.next,
            options,
            finish: info.finish(),
            finish_kind,
            hint: self.hint,
        }
    }
}
