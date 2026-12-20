//! Translate between a recorded starting path and Boards game files.
use super::record::{Decision, Event, MoveTrace, Record};
use crate::{
    event::RuleEvent,
    game::{Game, Position},
    Result,
};
use serde_json::{json, Value};

pub fn restore<G: Game>(
    game: &G,
    p: &Position<G::State>,
    rule: &RuleEvent,
) -> Result<(Position<G::State>, Event)> {
    let applied = rule.apply(game, p, None)?;
    let trace = applied.choice.map(|choice| {
        MoveTrace::new(
            p.ply,
            choice.selections,
            game.info().finish(),
            Decision::Recorded,
        )
    });
    Ok((
        applied.position,
        Event {
            rule: rule.clone(),
            trace,
        },
    ))
}

fn node(index: usize, event: &Event) -> Value {
    json!({"parent":index, "event":event.rule})
}

pub fn snapshot(record: &Record) -> Value {
    let nodes = record
        .events
        .iter()
        .enumerate()
        .map(|(i, event)| node(i, event))
        .collect::<Vec<_>>();
    json!({
        "version":1, "actionVersion":record.action_version, "rulesVersion":record.rules_version,
        "title":format!("AI game {}", record.index), "config":record.config,
        "head":nodes.len(), "tree":{"nodes":nodes}, "revision":0, "lineage":record.lineage(),
    })
}

/// Compare played paths independently of search metadata, generator seeds
/// and the order in which a structured move's selections were entered.
pub fn identities(record: &Record, game: &impl crate::ai::Evaluate) -> (String, String) {
    use sha2::{Digest, Sha256};
    let mut hash = Sha256::new();
    let info = game.info();
    let rules = game.opening_rules(&record.config);
    hash.update(
        serde_json::to_vec(&(info.id, info.version, rules, &info.board.neighbors)).unwrap(),
    );
    let mut start = hash.clone();
    for (i, event) in record.events.iter().enumerate() {
        hash.update(node(i, event).to_string());
        if i + 1 == record.branch_length {
            start = hash.clone();
        }
    }
    (
        format!("{:x}", start.finalize()),
        format!("{:x}", hash.finalize()),
    )
}
