use super::{Run, Store};
use crate::ai::runner::{
    lineup::{Selection, UNIFORM},
    service::PlayerSpec,
    training::{
        settings::TeacherPolicy,
        store::{candidate, Progress},
    },
};
use crate::ai::Contract;

pub(super) struct Teacher {
    pub player: PlayerSpec,
    pub binding: Selection,
    pub iteration: usize,
}

impl Teacher {
    pub fn select(run: &Run, contract: &Contract, store: &Store, previous: &Progress) -> Self {
        let selected = match run.settings.search.teacher_policy {
            TeacherPolicy::Latest => previous.candidate,
            TeacherPolicy::Promoted => previous.incumbent,
            TeacherPolicy::Fixed => None,
        };
        let (label, iteration) = if let Some(n) = selected {
            (candidate(n, "pt"), n)
        } else if run.warm {
            ("initial.pt".to_owned(), 0)
        } else {
            return Self {
                player: PlayerSpec::Named(UNIFORM.into()),
                binding: Selection::named(UNIFORM),
                iteration: 0,
            };
        };
        Self {
            player: PlayerSpec::checkpoint(&store.root, label.clone()),
            binding: Selection {
                id: None,
                model: Some(label),
                encoder: Some(contract.encoder.clone()),
            },
            iteration,
        }
    }
}
