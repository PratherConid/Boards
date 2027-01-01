use super::Run;
use crate::ai::runner::{
    lineup::{Selection, UNIFORM},
    training::{checkpoint, settings::TeacherPolicy, store::Progress},
};
use crate::ai::Contract;

pub(super) struct Teacher {
    pub binding: Selection,
    pub iteration: usize,
}

impl Teacher {
    pub fn select(run: &Run, contract: &Contract, previous: &Progress) -> Self {
        let search = Some(run.settings.search.player.clone());
        let selected = match run.settings.search.teacher_policy {
            TeacherPolicy::Latest => previous.candidate,
            TeacherPolicy::Promoted => previous.incumbent,
            TeacherPolicy::Fixed => None,
        };
        let (label, iteration) = if let Some(n) = selected {
            (previous.teacher(n).to_owned(), n)
        } else if run.warm {
            (checkpoint::INITIAL.to_owned(), 0)
        } else {
            return Self {
                binding: Selection::named(UNIFORM, search),
                iteration: 0,
            };
        };
        Self {
            binding: Selection {
                id: None,
                model: Some(label),
                encoder: Some(contract.encoder.clone()),
                search,
            },
            iteration,
        }
    }
}
