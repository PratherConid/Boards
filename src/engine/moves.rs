use crate::{Id, Info, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;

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
pub struct Choice {
    pub r#move: Move,
    pub label: String,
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
    /// order shared by search, recorded policy masks and replay.
    pub fn into_actions(mut self, info: &Info) -> (Vec<usize>, Option<Choice>) {
        if self.complete.is_some() {
            self.next.push(info.finish());
        }
        (self.next, self.complete)
    }

    pub fn view(&self, info: &Info) -> Value {
        let count = info.board.len();
        let options: Vec<_> = info
            .palette
            .iter()
            .enumerate()
            .filter_map(|(i, (id, label))| {
                let action = count + i;
                self.next
                    .contains(&action)
                    .then(|| json!({ "id":id,"label":label,"action":action }))
            })
            .collect();
        let mut value = json!({"vertices":self.next.iter().filter(|&&i|i<count).collect::<Vec<_>>(),
            "options":options,"finish":info.finish(),"canFinish":self.complete.is_some(),
            "finishLabel":if self.complete.as_ref().is_some_and(|c|c.r#move.fields.is_empty()){"Pass"}else{"Finish"}});
        if let Some(hint) = &self.hint {
            value["hint"] = json!(hint)
        }
        value
    }
}
