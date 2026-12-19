//! Reconstruct from the resolved setup. Neither the teacher, a random
//! number generator nor the board compiler is involved.
use super::Contract;
use super::{
    recipes::digest,
    record::{self, Event, Record, Teacher},
    streams,
    verify::Audit,
};
use crate::{
    ai::{evaluation::utilities, tensors::Topology, Evaluate},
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
    pub encoder: Option<&'a str>,
    pub learner: Option<&'a Contract>,
    pub teacher: Option<&'a super::lineup::Selection>,
}

impl Replay<'_> {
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
        encoder: None,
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
        let encoder = self
            .learner
            .map(|spec| spec.encoder.as_str())
            .or(self.encoder);
        let codec = if self.output == Output::Features || encoder.is_some() {
            registry.training_encoder(encoder.or(r.encoder.as_deref()))?
        } else {
            None
        };
        if let Some(spec) = self.learner {
            codec.ok_or("Missing training encoder.")?.check(spec)?;
            if self.output != Output::Features {
                if let Some(grid) = &spec.grid {
                    grid.check(&game.info().board)?;
                }
            }
        }
        if self.output == Output::Features && codec.is_none() {
            return Err("No encoder for these training examples.".into());
        }
        let mut audit = Audit::new(r);
        let mut rows = vec![];
        let mut nodes = vec![];
        let mut p = game.initial()?;
        for (node, event) in r.events.iter().enumerate() {
            let start = audit.offset;
            let next = advance(&game, &p, &mut audit, node, event)
                .map_err(|e| format!("Event {node}: {e}"))?;
            if let Some(codec) = codec.filter(|_| self.output == Output::Features) {
                for row in &r.examples[start..audit.offset] {
                    rows.push(codec.features(&game, &p, &Id::offsets(&row.draft))?);
                }
            }
            if self.output == Output::Snapshot {
                let automatic = matches!(event, Event::Move { .. }) && game.forced(&p).is_some();
                nodes.push(super::branch::node(node, event, automatic));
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
        if self.output == Output::Features {
            let board = &game.info().board;
            let grid = self.learner.and_then(|spec| spec.grid.as_ref());
            summary["topology"] = json!(&*Topology::new(board, grid)?);
            summary["topologyGroup"] = json!(super::topology::group(board));
            let encoder = codec.unwrap();
            summary["contract"] = json!(encoder.contract);
            let keys = encoder.contract.keys();
            let (start, trajectory) = super::branch::identities(r, &keys, board);
            summary["start"] = json!(start);
            summary["trajectory"] = json!(trajectory);
            summary["keys"] = json!(keys);
            summary["lineage"] = json!(r.lineage());
            let head = &encoder.head;
            let targets: Vec<_> = r
                .examples
                .iter()
                .map(|row| head.target(&r.values, row.actor.index()))
                .collect();
            summary["valueTargets"] = json!(targets);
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
    if p.result.is_some() {
        return Err("Events after game end.".into());
    }
    let seat = |id: Id| id.checked(game.info().seats.len()).ok_or("Invalid actor.");
    let recorded = node < audit.record.branch_length;
    match event {
        Event::Chance { outcome } => {
            if !game.outcomes(p).iter().any(|o| o.id == *outcome) {
                return Err("Unavailable chance outcome.".into());
            }
            game.resolve(p, outcome)
        }
        Event::Move {
            actor,
            ply,
            r#move,
            path,
            decision,
        } => {
            if !game.outcomes(p).is_empty() || game.actor(p) != Some(*actor) || *ply != p.ply {
                return Err("Wrong actor, event type or rule ply.".into());
            }
            let path =
                Id::checked_offsets(path, game.info().finish() + 1).ok_or("Invalid action ID.")?;
            let choice = game.decode(p, &path)?;
            if choice.r#move != *r#move {
                return Err("Selection path and structured move disagree.".into());
            }
            let visits = audit.decision(game, p, node, decision, &choice)?;
            audit.path(game, p, node, &path, visits)?;
            game.play(p, &game.validate(p, r#move)?)
        }
        Event::Resign { actor } if recorded => game.resign(p, seat(*actor)?),
        Event::Timeout { actor } if recorded => game.timeout(p, seat(*actor)?),
        Event::Draw if recorded => game.draw(p),
        _ => Err("Unexpected terminal event.".into()),
    }
}
