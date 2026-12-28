//! Reconstruct from the resolved setup. Neither the teacher, a random
//! number generator nor the board compiler is involved.
use super::{
    encoding::EncoderArgs,
    game_record::{Choices, GameRecord, Observations, Row},
    record::{self, Record, Teacher},
    streams,
    verify::Audit,
};
use crate::ai::{targets::AuxiliaryHeads, tensors::StaticInputs};
use crate::{
    ai::{BoundEncoder, Contract, Evaluate, ModelSpec, Registry, Utility},
    GameOperation, Result,
};
use serde_json::json;

pub(super) struct Decoded {
    pub game: GameRecord,
    pub contract: Contract,
}

/// Action-only replay needs neither a feature encoder nor a network. The
/// diagnostic stores offsets in the same order as sampled policy rows.
#[derive(Default)]
pub(super) struct ActionRows {
    pub width: usize,
    pub choices: Choices,
    pub offsets: Vec<usize>,
}

pub(super) enum Collect<'a> {
    Verify,
    Actions(&'a mut ActionRows),
    Features(&'a AuxiliaryHeads),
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
    heads: &AuxiliaryHeads,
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
            let (_, teacher) = expected.resolve_mcts(&registry)?;
            if r.teachers != [teacher] {
                return Err("Unexpected teacher for scheduled game.".into());
            }
        }
        let heads = match &self.collect {
            Collect::Features(h) => Some(*h),
            _ => None,
        };
        let encoding = self.bound_encoder(&game, &registry)?.zip(heads);
        let utility = G::Utility::read(&r.utility)?;
        if r.utility != utility.settings() {
            return Err("Incomplete game utility settings.".into());
        }
        let mut audit = Audit::<G>::new(r, &utility)?;
        let mut observations = Observations::new(heads.map_or(&[], |h| h.future_plies.as_slice()));
        let track_choices = matches!(self.collect, Collect::Actions(_))
            || heads.is_some_and(|h| h.future_actions > 0);
        let mut p = game.initial()?;
        for (node, event) in r.events.iter().enumerate() {
            let mut rows = vec![];
            let before = observations.choices.len();
            let next = audit
                .advance(&game, &p, node, event, |draft, action, legal, policy| {
                    if track_choices {
                        observations.choices.push(action);
                    }
                    if let (Some((bound, _)), Some(policy)) = (&encoding, policy) {
                        rows.push(Row {
                            features: bound.features(&game, &p, draft)?,
                            prefix: draft.len(),
                            next_choice: observations.choices.len(),
                            policy: legal.into_iter().zip(policy.iter().copied()).collect(),
                        });
                    }
                    Ok(())
                })
                .map_err(|e| format!("Event {node}: {e}"))?;
            if let (Collect::Actions(out), Some(decision)) = (&mut self.collect, event.decision()) {
                for _ in 0..decision.copies() {
                    out.offsets.extend(before + 1..=observations.choices.len());
                }
            }
            if !rows.is_empty() {
                observations.push(node, p.ply, rows);
            }
            if encoding.is_some() {
                observations.observe::<G>(&next, game.info().board.len())?;
            }
            p = next;
        }
        audit.finish()?;
        let result = p.result.as_ref().ok_or("Unfinished record.")?;
        let terminal = utility.terminal(&game, &p, result);
        let labels = game.terminal_data(&p);
        if r.plies != p.ply
            || r.result.as_ref() != Some(result)
            || r.utilities != terminal.utilities
            || r.ownership != labels.ownership
        {
            return Err("Terminal result, utility or labels do not match the replay.".into());
        }
        let Some((bound, heads)) = encoding else {
            if let Collect::Actions(out) = self.collect {
                out.width = game.info().finish() + 1;
                out.choices = observations.choices;
            }
            return Ok(None);
        };
        if labels.score_scale > 0. {
            let scores = terminal
                .scores
                .as_ref()
                .ok_or("Missing terminal scores for the learner.")?;
            if scores.len() != bound.contract.layout.outputs.scores.len()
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
