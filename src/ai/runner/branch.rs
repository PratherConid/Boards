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
        "head":nodes.len(), "tree":{"nodes":nodes}, "revision":0,
    })
}
