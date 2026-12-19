//! Translate between a recorded starting path and Boards game files.
use super::record::{Decision, Event, Record};
use crate::{
    game::{Game, Position},
    moves::Move,
    Id, Result,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum Saved {
    Move {
        actor: Id,
        r#move: Move,
        #[serde(default)]
        automatic: bool,
    },
    Chance {
        outcome: String,
    },
    Resign {
        actor: Id,
    },
    Timeout {
        actor: Id,
    },
    Draw,
}

pub fn restore<G: Game>(
    game: &G,
    p: &Position<G::State>,
    source: &Value,
) -> Result<(Position<G::State>, Event)> {
    let saved = serde_json::from_value(source.clone())
        .map_err(|e| format!("Invalid starting event: {e}"))?;
    let seat = |id: Id| id.checked(game.info().seats.len()).ok_or("Unknown seat.");
    if p.result.is_some() {
        return Err("Starting path continues beyond a terminal position.".into());
    }
    match saved {
        Saved::Move {
            actor,
            r#move,
            automatic,
        } => {
            let forced = game.forced(p);
            if game.actor(p) != Some(actor)
                || !game.outcomes(p).is_empty()
                || forced.is_some() != automatic
                || forced.as_ref().is_some_and(|m| *m != r#move)
            {
                return Err("Wrong actor or automatic move in starting path.".into());
            }
            let choice = game.validate(p, &r#move)?;
            let next = game.play(p, &choice)?;
            Ok((
                next,
                Event::played(p, choice, game.info().finish(), Decision::Recorded),
            ))
        }
        Saved::Chance { outcome } => Ok((game.resolve(p, &outcome)?, Event::Chance { outcome })),
        Saved::Resign { actor } => Ok((game.resign(p, seat(actor)?)?, Event::Resign { actor })),
        Saved::Timeout { actor } => Ok((game.timeout(p, seat(actor)?)?, Event::Timeout { actor })),
        Saved::Draw => Ok((game.draw(p)?, Event::Draw)),
    }
}

pub fn node(index: usize, event: &Event, automatic: bool) -> Value {
    let event = match event {
        Event::Move { actor, r#move, .. } => Saved::Move {
            actor: *actor,
            r#move: r#move.clone(),
            automatic,
        },
        Event::Chance { outcome } => Saved::Chance {
            outcome: outcome.clone(),
        },
        Event::Resign { actor } => Saved::Resign { actor: *actor },
        Event::Timeout { actor } => Saved::Timeout { actor: *actor },
        Event::Draw => Saved::Draw,
    };
    json!({"parent":index, "event":event})
}

pub fn snapshot(record: &Record, nodes: Vec<Value>) -> Value {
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
        hash.update(node(i, event, false).to_string());
        if i + 1 == record.branch_length {
            start = hash.clone();
        }
    }
    (
        format!("{:x}", start.finalize()),
        format!("{:x}", hash.finalize()),
    )
}
