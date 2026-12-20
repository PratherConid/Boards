//! Reconstruct from the resolved setup. Neither the teacher, a random
//! number generator nor the board compiler is involved.
use super::{
    encoding::EncoderArgs,
    recipes::digest,
    record::{self, Event, Record, Teacher},
    streams, targets,
    verify::Audit,
};
use crate::ai::{ports::horizons, tensors::Topology};
use crate::{
    ai::{evaluation::utilities, Codec, Contract, Evaluate, Registry},
    event::RuleEvent,
    game::Position,
    GameOperation, Id, Result,
};
use serde_json::{json, Value};
use std::sync::Arc;

/// Only the standalone replay command serializes reconstructed tensors to JSON.
pub(super) struct Decoded<'a> {
    pub topology: Arc<Topology>,
    pub topology_group: String,
    pub contract: Contract,
    pub start: String,
    pub trajectory: String,
    pub decisions: Vec<targets::DecisionRows<'a>>,
}

pub(super) enum Verified<'a> {
    Summary,
    Snapshot(Value),
    Features(Box<Decoded<'a>>),
}

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Output {
    Summary,
    Features,
    Snapshot,
}

pub(super) struct Replay<'r, 'a> {
    pub record: &'r Record,
    pub output: Output,
    pub encoder: &'a EncoderArgs,
    pub learner: Option<&'a Contract>,
    pub teacher: Option<&'a super::lineup::Selection>,
}

impl<'r> Replay<'r, '_> {
    /// A learner defines its complete input. Explicit settings re-encode old
    /// records. Without either override, reproduce the recorded codec.
    fn codec<G: Evaluate>(&self, game: &G, registry: &Registry<G>) -> Result<Option<Codec<G>>> {
        if let Some(spec) = self.learner {
            let encoder = registry
                .training_encoder(Some(&spec.encoder))?
                .ok_or("No encoder for this learner.")?;
            let codec = encoder.bind(game, spec)?;
            if self.output != Output::Features {
                if let Some(grid) = &codec.contract.grid {
                    grid.check(&game.info().board)?;
                }
            }
            return Ok(Some(codec));
        }
        if self.output != Output::Features && !self.encoder.specified() {
            return Ok(None);
        }
        let saved = self
            .record
            .encoder
            .as_deref()
            .map(|id| (id, &self.record.encoder_options));
        self.encoder.configure(game, registry, saved).map(Some)
    }

    fn execute(self) -> Result<Verified<'r>> {
        let game = self.record;
        crate::with_game(game.config.clone(), self).map_err(|e| format!("Task {}: {e}", game.index))
    }

    pub fn validate(self) -> Result<Value> {
        let r = self.record;
        let result = self.execute()?;
        let mut summary =
            json!({"index":r.index,"samples":r.samples(),"setupDigest":r.setup_digest});
        match result {
            Verified::Summary => (),
            Verified::Snapshot(saved) => return Ok(saved),
            Verified::Features(decoded) => {
                summary["topology"] = json!(&*decoded.topology);
                summary["topologyGroup"] = json!(decoded.topology_group);
                summary["contract"] = json!(decoded.contract);
                summary["start"] = json!(decoded.start);
                summary["trajectory"] = json!(decoded.trajectory);
                summary["keys"] = json!(decoded.contract.keys());
                summary["lineage"] = json!(r.lineage());
                // Flatten only for consumers of the standalone JSON command.
                let mut values = vec![];
                let mut policies = vec![];
                let mut features = vec![];
                let mut temporal = vec![vec![]; horizons().len()];
                for decision in &decoded.decisions {
                    for prefix in &decision.prefixes {
                        values.push(decision.utility);
                        policies.push(&prefix.policy.weights);
                        features.push(&prefix.features);
                        for (rows, target) in temporal.iter_mut().zip(&decision.temporal) {
                            rows.push(target);
                        }
                    }
                }
                summary["valueTargets"] = json!(values);
                for ((name, _), rows) in horizons().iter().zip(temporal) {
                    summary["temporalTargets"][name] = json!(rows);
                }
                summary["policyTargets"] = json!(policies);
                summary["features"] = json!(features);
            }
        }
        Ok(summary)
    }
}

pub(super) fn decode<'a>(
    record: &'a Record,
    learner: &Contract,
    teacher: Option<&super::lineup::Selection>,
) -> Result<Decoded<'a>> {
    let replay = Replay {
        record,
        output: Output::Features,
        encoder: &EncoderArgs::default(),
        learner: Some(learner),
        teacher,
    };
    match replay.execute()? {
        Verified::Features(decoded) => Ok(*decoded),
        _ => Err("Missing replay observations.".into()),
    }
}

#[cfg(test)]
pub fn validate(record: &Record) -> Result<Value> {
    Replay {
        record,
        output: Output::Summary,
        encoder: &EncoderArgs::default(),
        learner: None,
        teacher: None,
    }
    .validate()
}

impl<'a> GameOperation for Replay<'a, '_> {
    type Output = Verified<'a>;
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
        let codec = self
            .codec(&game, &registry)?
            .filter(|_| self.output == Output::Features);
        let mut audit = Audit::new(r);
        let mut groups = vec![];
        let mut nodes = vec![];
        let mut p = game.initial()?;
        for (node, event) in r.events.iter().enumerate() {
            let (next, policies) = advance(&game, &p, &mut audit, node, event)
                .map_err(|e| format!("Event {node}: {e}"))?;
            if let Some(codec) = &codec {
                if !policies.is_empty() {
                    let mut rows = Vec::with_capacity(policies.len());
                    for policy in policies {
                        let draft = Id::offsets(&policy.example.draft);
                        let features = codec.features(&game, &p, &draft)?;
                        rows.push(targets::Prefix { policy, features });
                    }
                    groups.push(rows);
                }
            }
            if self.output == Output::Snapshot {
                nodes.push(super::branch::node(node, event));
            }
            p = next;
        }
        audit.finish()?;
        let result = p.result.as_ref().ok_or("Unfinished record.")?;
        if r.plies != p.ply
            || r.result != json!(result)
            || r.values != utilities(result, game.info().seats.len())
            || r.ownership != game.terminal_labels(&p)
        {
            return Err("Terminal result, utility or labels do not match the replay.".into());
        }
        if self.output == Output::Snapshot {
            return Ok(Verified::Snapshot(super::branch::snapshot(r, nodes)));
        }
        let Some(codec) = codec else {
            return Ok(Verified::Summary);
        };
        let board = &game.info().board;
        let (start, trajectory) = super::branch::identities(r, &game);
        Ok(Verified::Features(Box::new(Decoded {
            topology: codec.topology(&game)?,
            topology_group: super::topology::group(board),
            start,
            trajectory,
            decisions: targets::label(r, &codec.head, board.len(), groups),
            contract: codec.contract,
        })))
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

fn advance<'a, G: Evaluate>(
    game: &G,
    p: &Position<G::State>,
    audit: &mut Audit<'a>,
    node: usize,
    event: &Event,
) -> Result<(Position<G::State>, Vec<targets::Verified<'a>>)> {
    let applied = event.rule.apply(game, p, None)?;
    let labels = match (&event.rule, &event.trace) {
        (RuleEvent::Move { r#move, .. }, Some(trace)) => {
            if trace.ply != p.ply {
                return Err("Wrong rule ply.".into());
            }
            let path = Id::checked_offsets(&trace.path, game.info().finish() + 1)
                .ok_or("Invalid action ID.")?;
            let choice = game.decode(p, &path)?;
            if choice.r#move != *r#move {
                return Err("Selection path and structured move disagree.".into());
            }
            let labelled = audit.decision(game, p, node, &trace.decision, &choice, &path)?;
            audit.path(game, p, node, &path, labelled)?
        }
        (RuleEvent::Move { .. }, None) | (_, Some(_)) => {
            return Err("Missing or unexpected move trace.".into())
        }
        (RuleEvent::Chance { .. }, None) => vec![],
        _ if node < audit.record.branch_length => vec![],
        _ => return Err("Unexpected terminal event.".into()),
    };
    Ok((applied.position, labels))
}
