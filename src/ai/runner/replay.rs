//! Reconstruct from the resolved setup. Neither the teacher, a random
//! number generator nor the board compiler is involved.
use super::{
    encoding::EncoderArgs,
    game_record::{GameRecord, PolicyTarget, Row},
    recipes::digest,
    record::{self, Record, Teacher},
    streams, targets,
    verify::Audit,
};
use crate::ai::{selfplay::Weights, tensors::StaticInputs};
use crate::{
    ai::{Codec, Contract, Evaluate, ModelSpec, Registry, Utility},
    GameOperation, Result,
};
use serde_json::json;

pub(super) struct Decoded {
    pub game: GameRecord,
    pub topology_group: String,
    pub contract: Contract,
    pub start: String,
    pub trajectory: String,
}

pub(super) struct Replay<'a> {
    pub record: &'a Record,
    /// None checks the trajectory without collecting training observations.
    pub policy: Option<PolicyTarget>,
    /// Diagnostics can consume the original weights before normalization.
    pub observe: &'a mut dyn FnMut(&targets::Example, Weights),
    pub encoder: &'a EncoderArgs,
    pub learner: Option<&'a ModelSpec>,
    pub teacher: Option<&'a super::lineup::Selection>,
}

impl Replay<'_> {
    /// A learner defines its complete input. Explicit settings re-encode old
    /// records. Without either override, reproduce the recorded codec.
    fn codec<G: Evaluate>(&self, game: &G, registry: &Registry<G>) -> Result<Option<Codec<G>>> {
        if let Some(spec) = self.learner {
            let encoder = registry
                .training_encoder(Some(&spec.contract.encoder))?
                .ok_or("No encoder for this learner.")?;
            let codec = encoder.bind(game, spec)?;
            if self.policy.is_none() {
                if let Some(grid) = &codec.contract.grid {
                    grid.check(&game.info().board)?;
                }
            }
            return Ok(Some(codec));
        }
        if self.policy.is_none() && !self.encoder.specified() {
            return Ok(None);
        }
        let saved = self
            .record
            .encoder
            .as_deref()
            .map(|id| (id, &self.record.encoder_options));
        self.encoder.configure(game, registry, saved).map(Some)
    }

    pub fn execute(self) -> Result<Option<Decoded>> {
        let game = self.record;
        crate::with_game(game.config.clone(), self).map_err(|e| format!("Task {}: {e}", game.index))
    }
}

pub(super) fn decode(
    record: &Record,
    learner: &ModelSpec,
    teacher: Option<&super::lineup::Selection>,
    target: PolicyTarget,
    mut observe: impl FnMut(&targets::Example, Weights),
) -> Result<Decoded> {
    Replay {
        record,
        policy: Some(target),
        observe: &mut observe,
        encoder: &EncoderArgs::default(),
        learner: Some(learner),
        teacher,
    }
    .execute()?
    .ok_or_else(|| "Missing replay observations.".into())
}

#[cfg(test)]
pub fn validate(record: &Record) -> Result<()> {
    Replay {
        record,
        policy: None,
        observe: &mut |_, _| {},
        encoder: &EncoderArgs::default(),
        learner: None,
        teacher: None,
    }
    .execute()
    .map(|_| ())
}

impl GameOperation for Replay<'_> {
    type Output = Option<Decoded>;
    fn apply<G: Evaluate>(self, game: G) -> Result<Self::Output> {
        let r = self.record;
        check_header(r, &game)?;
        let registry = super::lineup::registry(&game)?;
        if let Some(expected) = self.teacher {
            let (_, teacher) = expected.resolve_mcts(&registry)?;
            if r.teachers != [teacher] {
                return Err("Unexpected teacher for scheduled game.".into());
            }
        }
        let encoding = self.codec(&game, &registry)?.zip(self.policy);
        let utility = G::Utility::read(&r.utility)?;
        if r.utility != utility.settings() {
            return Err("Incomplete game utility settings.".into());
        }
        let mut audit = Audit::<G>::new(r, &utility);
        let mut groups = vec![];
        let mut p = game.initial()?;
        for (node, event) in r.events.iter().enumerate() {
            let mut rows = vec![];
            let next = audit
                .advance(&game, &p, node, event, |example, weights, draft| {
                    if let Some((codec, target)) = &encoding {
                        let features = codec.features(&game, &p, draft)?;
                        rows.push(Row::new(features, example, &weights, *target)?);
                        (self.observe)(example, weights);
                    }
                    Ok(())
                })
                .map_err(|e| format!("Event {node}: {e}"))?;
            if !rows.is_empty() {
                groups.push((node, p.actor.index(), rows));
            }
            p = next;
        }
        audit.finish()?;
        let result = p.result.as_ref().ok_or("Unfinished record.")?;
        let terminal = utility.terminal(&game, &p, result);
        if r.plies != p.ply
            || r.result.as_ref() != Some(result)
            || r.values != terminal.utilities
            || r.ownership != game.terminal_labels(&p)
        {
            return Err("Terminal result, utility or labels do not match the replay.".into());
        }
        let Some((codec, _)) = encoding else {
            return Ok(None);
        };
        let board = &game.info().board;
        let (start, trajectory) = super::branch::identities(r, &game);
        Ok(Some(Decoded {
            game: GameRecord::finish(
                r,
                terminal.targets(),
                &codec.head,
                StaticInputs::new(board, codec.contract.grid.as_ref())?,
                groups,
            ),
            topology_group: super::topology::group(board),
            start,
            trajectory,
            contract: codec.contract,
        }))
    }
}

fn check_header<G: Evaluate>(r: &Record, game: &G) -> Result<()> {
    r.origin.validate()?;
    if r.format != record::FORMAT
        || r.targets != record::TARGETS
        || r.streams != streams::VERSION
        || r.rules_version != game.info().version
        || r.action_version != 1
        || r.setup_digest != digest(&r.config)
        || r.config != json!(game.definition())
    {
        return Err("Record, rules, targets or resolved setup changed.".into());
    }
    // Historical records carry their own seat assignments. The current
    // pairing schedule only governs new draws.
    r.plan.validate()?;
    let lineup = if r.plan.paired() {
        r.teachers.len() == 2 && matches!(r.seat_players.as_slice(), [0, 1] | [1, 0])
    } else {
        r.teachers.len() == 1 && r.seat_players.iter().all(|&k| k == 0)
    };
    if !lineup
        || r.seat_players.len() != game.info().seats.len()
        || r.branch_length > r.events.len()
        || r.teachers.iter().any(|t| match t {
            Teacher::Mcts {
                evaluator,
                model,
                encoder,
                ..
            } => evaluator.is_empty() || model.is_some() != encoder.is_some(),
            Teacher::Sample { algorithm } => algorithm.is_empty() || !r.plan.paired(),
        })
        || r.run.is_empty()
        || r.split.is_empty()
    {
        return Err("Invalid teacher, task or budget.".into());
    }
    Ok(())
}
