use super::{Result, Run, Store};
use crate::ai::runner::{
    lineup::{Selection, UNIFORM},
    service::PlayerSpec,
    training::{files, settings::TeacherPolicy, store::Progress},
};
use crate::ai::Contract;

pub(super) struct Teacher {
    pub player: PlayerSpec,
    pub binding: Selection,
    pub iteration: usize,
}

impl Teacher {
    pub fn select(
        run: &Run,
        contract: &Contract,
        store: &Store,
        previous: &Progress,
    ) -> Result<Self> {
        let selected = match run.settings.search.teacher_policy {
            TeacherPolicy::Latest => previous.candidate.as_ref(),
            TeacherPolicy::Promoted => previous.incumbent.as_ref(),
            TeacherPolicy::Fixed => None,
        };
        let (path, hash, iteration) = if let Some(candidate) = selected {
            (
                store.candidate(candidate, false)?,
                &candidate.weights,
                candidate.iteration,
            )
        } else if run.warm.is_some() {
            let path = store.root.join("initial.pt");
            files::verify(&path, &run.initial_weights, "initial network")?;
            (path, &run.initial_weights, 0)
        } else {
            return Ok(Self {
                player: PlayerSpec::Named(UNIFORM.into()),
                binding: Selection::named(UNIFORM),
                iteration: 0,
            });
        };
        Ok(Self {
            player: PlayerSpec::checkpoint(path),
            binding: Selection {
                id: None,
                model: Some(hash.clone()),
                encoder: Some(contract.encoder.clone()),
            },
            iteration,
        })
    }
}
