//! Reconstruct from the resolved setup. Neither the teacher, a random
//! number generator nor the board compiler is involved.
use super::{
    encoding::EncoderArgs,
    game_record::{GameRecord, Observations, Policies},
    record::{self, Record, Teacher},
    streams,
    verify::Audit,
};
use crate::ai::{targets::NetworkHeads, tensors::StaticInputs};
use crate::{
    ai::{BoundEncoder, Contract, Evaluate, ModelSpec, Projection, Registry, Utility},
    GameOperation, Result,
};
use serde_json::json;

pub(super) struct Decoded {
    pub game: GameRecord,
    pub contract: Contract,
}

/// Policy inspection for games without a feature encoder.
#[derive(Default)]
pub(super) struct PolicyRows {
    pub policies: Policies,
    pub indices: Vec<usize>,
}

pub(super) enum Collect<'a> {
    Verify,
    Policies(usize, &'a mut PolicyRows),
    Features(&'a NetworkHeads),
}

pub(super) struct Replay<'a> {
    pub record: &'a Record,
    pub collect: Collect<'a>,
    pub encoder: &'a EncoderArgs,
    pub learner: Option<&'a ModelSpec>,
    pub teacher: Option<&'a super::lineup::Selection>,
}

impl Replay<'_> {
    /// A learner defines its complete input. Explicit settings re-encode old
    /// records. Without either override, reproduce the recorded encoder.
    fn bound_encoder<G: Evaluate>(
        &self,
        game: &G,
        registry: &Registry<G>,
    ) -> Result<Option<BoundEncoder<G>>> {
        let features = matches!(self.collect, Collect::Features(_));
        if let Some(spec) = self.learner {
            if self.record.utility != spec.utility {
                return Err("Record and learner use different game utility settings.".into());
            }
            let encoder = registry
                .training_encoder(Some(&spec.contract.encoder))?
                .ok_or("No encoder for this learner.")?;
            let bound = encoder.bind(game, spec)?;
            if !features {
                if let Some(grid) = &bound.contract.grid {
                    grid.check(&game.info().board)?;
                }
            }
            return Ok(Some(bound));
        }
        if !features && !self.encoder.specified() {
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
    heads: &NetworkHeads,
    teacher: Option<&super::lineup::Selection>,
) -> Result<Decoded> {
    Replay {
        record,
        collect: Collect::Features(heads),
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
        collect: Collect::Verify,
        encoder: &EncoderArgs::default(),
        learner: None,
        teacher: None,
    }
    .execute()
    .map(|_| ())
}

impl GameOperation for Replay<'_> {
    type Output = Option<Decoded>;
    fn apply<G: Evaluate>(mut self, game: G) -> Result<Self::Output> {
        let r = self.record;
        check_header(r, &game)?;
        let registry = super::lineup::registry(&game)?;
        if let Some(expected) = self.teacher {
            let teacher = expected.resolve_mcts(&registry)?.teacher(None);
            if r.teachers != [teacher] {
                return Err("Unexpected teacher for scheduled game.".into());
            }
        }
        let (heads, horizon) = match &self.collect {
            Collect::Verify => (None, None),
            Collect::Policies(count, _) => (None, Some(*count)),
            Collect::Features(h) => (Some(*h), Some(h.future_action_count())),
        };
        let encoding = self.bound_encoder(&game, &registry)?.zip(heads);
        let utility = G::Utility::read(&r.utility)?;
        for player in &r.teachers {
            if let Teacher::Mcts { search, .. } = player {
                search.puct.validate()?;
                G::Utility::read_search(&search.utility)?;
            }
        }
        if r.utility != utility.settings() {
            return Err("Incomplete game utility settings.".into());
        }
        let mut audit = Audit::<G>::new(r, &utility)?;
        let mut observations = Observations::new(heads.map_or(&[], |h| h.future_plies.as_slice()));
        let mut p = game.initial()?;
        for node in 0..r.events.len() {
            let next = audit
                .advance(&game, &p, node, |point, legal, root| {
                    let Some(count) = horizon else { return Ok(()) };
                    let copies = root.copies as usize;
                    let index = observations.choice(legal, &root.policy, copies > 0, count);
                    if copies > 0 {
                        if let Some((bound, _)) = &encoding {
                            let prefix = point.prefix();
                            let features = bound.features(&game, &p, prefix)?;
                            observations.push(index, p.ply, prefix.len(), features);
                        }
                        if let Collect::Policies(_, out) = &mut self.collect {
                            out.indices.extend(std::iter::repeat_n(index, copies));
                        }
                    }
                    Ok(())
                })
                .map_err(|e| format!("Event {node}: {e}"))?;
            if encoding.is_some() {
                observations.observe::<G>(&next, game.info().board.len())?;
            }
            p = next;
        }
        audit.finish()?;
        let result = p.result.as_ref().ok_or("Unfinished record.")?;
        let terminal = utility.base(&game).terminal(&game, &p, result);
        let labels = game.terminal_data(&p);
        if r.plies != p.ply
            || r.result.as_ref() != Some(result)
            || r.utilities != terminal.utilities
            || r.ownership != labels.ownership
        {
            return Err("Terminal result, utility or labels do not match the replay.".into());
        }
        let Some((bound, heads)) = encoding else {
            if let Collect::Policies(_, out) = self.collect {
                out.policies = observations.policies;
            }
            return Ok(None);
        };
        if labels.score_scale > 0. {
            let scores = terminal
                .scores
                .as_ref()
                .ok_or("Missing terminal scores for the learner.")?;
            if scores.len() != bound.outputs.scores.len()
                || scores.iter().any(|&x| !(x as f32).is_finite())
            {
                return Err("Invalid terminal scores for the learner.".into());
            }
        }
        let board = &game.info().board;
        Ok(Some(Decoded {
            game: GameRecord::finish(
                r,
                terminal,
                labels.score_scale,
                StaticInputs::new(board, bound.contract.grid.as_ref())?,
                bound.outputs,
                observations,
                heads,
            ),
            contract: bound.contract,
        }))
    }
}

fn check_header<G: Evaluate>(r: &Record, game: &G) -> Result<()> {
    if r.format != record::FORMAT
        || r.streams != streams::VERSION
        || r.rules_version != game.info().version
        || r.action_version != 1
        || r.config != json!(game.definition())
    {
        return Err("Incompatible record, rules, action version or resolved setup.".into());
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
            Teacher::External { protocol, model } => {
                protocol.is_empty() || model.is_empty() || !r.plan.paired()
            }
        })
        || r.run.is_empty()
        || r.split.is_empty()
    {
        return Err("Invalid teacher, task or budget.".into());
    }
    Ok(())
}
