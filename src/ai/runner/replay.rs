//! Reconstruct from the resolved setup. Neither the teacher, a random
//! number generator nor the board compiler is involved.
use super::{
    encoding::EncoderArgs,
    recipes::digest,
    record::{self, Event, Record, Teacher},
    streams,
    verify::Audit,
};
use crate::{
    ai::{evaluation::utilities, Codec, Contract, Evaluate, Registry},
    event::RuleEvent,
    game::Position,
    GameOperation, Id, Result,
};
use serde_json::{json, Value};

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Output {
    Summary,
    Features,
    Snapshot,
}

pub(super) struct Replay<'a> {
    pub record: &'a Record,
    pub output: Output,
    pub encoder: &'a EncoderArgs,
    pub learner: Option<&'a Contract>,
    pub teacher: Option<&'a super::lineup::Selection>,
}

impl Replay<'_> {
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

    pub fn validate(self) -> Result<Value> {
        let game = self.record;
        crate::with_game(game.config.clone(), self).map_err(|e| format!("Task {}: {e}", game.index))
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

impl GameOperation for Replay<'_> {
    type Output = Value;
    fn apply<G: Evaluate>(self, game: G) -> Result<Value> {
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
        let mut rows = vec![];
        let mut nodes = vec![];
        let mut p = game.initial()?;
        for (node, event) in r.events.iter().enumerate() {
            let start = audit.policies.len();
            let next = advance(&game, &p, &mut audit, node, event)
                .map_err(|e| format!("Event {node}: {e}"))?;
            if let Some(codec) = &codec {
                for row in &r.examples[start..audit.policies.len()] {
                    rows.push(codec.features(&game, &p, &Id::offsets(&row.draft))?);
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
            return Ok(super::branch::snapshot(r, nodes));
        }
        let mut summary =
            json!({"index":r.index,"samples":r.samples(),"setupDigest":r.setup_digest});
        if let Some(codec) = codec {
            let board = &game.info().board;
            summary["topology"] = json!(&*codec.topology(&game)?);
            summary["topologyGroup"] = json!(super::topology::group(board));
            summary["contract"] = json!(codec.contract);
            let keys = codec.contract.keys();
            let (start, trajectory) = super::branch::identities(r, &game);
            summary["start"] = json!(start);
            summary["trajectory"] = json!(trajectory);
            summary["keys"] = json!(keys);
            summary["lineage"] = json!(r.lineage());
            let head = &codec.head;
            let targets: Vec<_> = r
                .examples
                .iter()
                .map(|row| head.target(&r.values, row.actor.index()))
                .collect();
            summary["valueTargets"] = json!(targets);
            summary["temporalTargets"] = json!(super::targets::temporal(r, head, board.len()));
            summary["policyTargets"] = json!(audit.policies);
            summary["features"] = json!(rows);
        }
        Ok(summary)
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
    let lineup = match r.teachers.len() {
        1 => r.seat_players.iter().all(|&k| k == 0),
        2 => matches!(r.seat_players.as_slice(), [0, 1] | [1, 0]),
        _ => false,
    };
    if let Some(settings) = &r.plan.exploration {
        settings.validate()?;
    }
    if !lineup
        || r.plan.exploration.is_some() != (r.teachers.len() == 1)
        || r.teachers.len() == 2 && r.plan.cheap_probability != 0.
        || r.seat_players.len() != game.info().seats.len()
        || r.branch_length > r.events.len()
        || r.teachers.iter().any(|t| match t {
            Teacher::Mcts {
                evaluator,
                model,
                encoder,
                ..
            } => evaluator.is_empty() || model.is_some() != encoder.is_some(),
            Teacher::Sample { algorithm } => algorithm.is_empty() || r.teachers.len() == 1,
        })
        || r.plan.time_ms == Some(0)
        || r.plan.visits == 0
        || r.plan.cheap_visits == 0
        || r.plan.cheap_visits > r.plan.visits
        || !(0.0..=1.0).contains(&r.plan.cheap_probability)
        || r.run.is_empty()
        || r.split.is_empty()
    {
        return Err("Invalid teacher, task or budget.".into());
    }
    Ok(())
}

fn advance<G: Evaluate>(
    game: &G,
    p: &Position<G::State>,
    audit: &mut Audit<'_>,
    node: usize,
    event: &Event,
) -> Result<Position<G::State>> {
    let applied = event.rule.apply(game, p, None)?;
    match (&event.rule, &event.trace) {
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
            audit.path(game, p, node, &path, labelled)?;
        }
        (RuleEvent::Move { .. }, None) | (_, Some(_)) => {
            return Err("Missing or unexpected move trace.".into())
        }
        (RuleEvent::Chance { .. }, None) => {}
        _ if node < audit.record.branch_length => {}
        _ => return Err("Unexpected terminal event.".into()),
    }
    Ok(applied.position)
}
