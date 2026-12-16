use super::*;
use crate::{game::Game, graph::Grid, quantum::Quantum};

#[test]
fn othello_rejects_unregistered_random_opponent() {
    let args = "match --sizes 4 --games 2 --against random";
    assert_eq!(
        run(args.split_whitespace().map(String::from)).unwrap_err(),
        "Unknown evaluator 'random' for this game."
    );
}

#[test]
fn selfplay_keeps_each_policy_aligned_with_the_recorded_branch() {
    let mut options = Options::parse(
        true,
        ["--output", "unused", "--visits", "16", "--seed", "1072"]
            .map(String::from)
            .into_iter(),
    )
    .unwrap();
    let config = json!({
        "game":"quantum-go", "players":2, "board":Grid::square(4).graph().unwrap(),
        "resolution":"random", "resolutionOrder":"opponents-first", "resolveSameColor":true,
        "touchAutocollapse":false, "failedPlacement":"restore", "groupSizes":[1,2,3],
    });
    options.configurations = vec![config.clone()];
    let entries = crate::with_game(config.clone(), Catalog).unwrap();
    let service = Service::new(&options.model, &options, &entries).unwrap();
    let mut players = [service.player(), service.player()];
    let record = json!(play::play(&options, 0, &mut players).unwrap());
    let game = Quantum::new(config).unwrap();
    let mut p = game.initial().unwrap();
    let mut rows = record["examples"].as_array().unwrap().iter().peekable();
    let mut saw_draft = false;
    let mut saw_chance = false;
    for (node, event) in record["events"].as_array().unwrap().iter().enumerate() {
        while let Some(row) = rows.next_if(|r| r["node"] == node) {
            let draft: Vec<usize> = serde_json::from_value(row["draft"].clone()).unwrap();
            saw_draft |= !draft.is_empty();
            let legal = game.inspect(&p, &draft);
            let mut actions = legal.next;
            if legal.complete.is_some() {
                actions.push(game.info().finish());
            }
            let mut selected = false;
            let policy = row["policy"].as_array().unwrap();
            assert_eq!(actions.len(), policy.len());
            for (action, target) in actions.into_iter().zip(policy) {
                assert_eq!(target[0], action);
                let visits = target[1].as_u64().unwrap();
                assert!(target[2].as_u64().unwrap() <= visits);
                selected |= row["selected"] == action && visits > 0;
            }
            assert!(selected);
            assert_eq!(row["actor"], p.actor.index());
            assert_eq!(row["value"], record["values"][p.actor.index()]);
        }
        p = if let Some(outcome) = event["outcome"].as_str() {
            saw_chance = true;
            game.resolve(&p, outcome).unwrap()
        } else {
            let m = serde_json::from_value(event["move"].clone()).unwrap();
            game.play(&p, &game.validate(&p, &m).unwrap()).unwrap()
        };
    }
    assert!(rows.next().is_none() && saw_draft && saw_chance);
    assert_eq!(record["result"], json!(p.result.unwrap()));
}
