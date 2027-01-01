use super::*;
use crate::game::GameMetadata;
use external::{Engine, Player, Reply, Turn};
use futures::future::LocalBoxFuture;

#[test]
fn match_search_requires_named_settings_and_a_native_opponent() {
    for args in [
        r#"--against default --model-search []"#,
        r#"--against default --against-search {"puct":["sequential"]}"#,
        r#"--against-katago test.bin --config game.json --against-search {}"#,
    ] {
        assert!(
            Command::try_parse_from(std::iter::once("match").chain(args.split_whitespace()))
                .is_err()
        );
    }

    // A sampler must reject even an explicit request for the default mode.
    let args = r#"match --sizes 4 --games 2 --workers 1 --against random --against-search {"puct":{"mode":"sequential"}}"#;
    let error = run(args.split_whitespace().map(String::from)).unwrap_err();
    assert!(
        error.ends_with("A move sampler cannot use MCTS settings."),
        "{error}"
    );
}

#[test]
fn match_search_belongs_to_the_player_after_swapping_seats() -> Result<()> {
    let mut go: Value =
        serde_json::from_str(include_str!("../../../../training/go-benchmark.json")).unwrap();
    go["rules"]["turns"][0]["stones"] = json!([1, 2]);
    go["rules"]["moveBounds"] = json!({"maxPlies": 2});
    let flat = json!({"puct":{"mode":"flat"}, "utility":{"dynamicScoreFraction":0.75}});
    let sequential = json!({"puct":{"mode":"sequential"}, "utility":{"dynamicScoreFraction":0}});
    let pair = |a: &Value, b: &Value| -> Result<_> {
        let mut options = game_options(&format!(
            "match --model score-atari --against score-atari --games 2 --opening 0 --visits 32 \
             --model-search {a} --against-search {b}"
        ));
        options.pool = parse_pool(go.clone())?;
        let round = driver::Round::new(options)?;
        Ok([run_builtin(&round), run_builtin(&round)])
    };
    let mixed = pair(&flat, &sequential)?;
    let controls = [pair(&flat, &flat)?, pair(&sequential, &sequential)?];
    for (i, game) in mixed.iter().enumerate() {
        assert_eq!(game.seat_players, [i, 1 - i]);
        let saved = json!(game);
        assert_eq!(saved["teachers"][0]["search"]["puct"]["mode"], "flat");
        assert_eq!(saved["teachers"][1]["search"]["puct"]["mode"], "sequential");
        for (teacher, fraction) in game.teachers.iter().zip([0.75, 0.]) {
            let record::Teacher::Mcts { search, .. } = teacher else {
                unreachable!()
            };
            assert_eq!(search.utility["dynamicScoreFraction"], fraction);
            assert_eq!(search.utility["dynamicCenterScale"], 0.75);
        }
        replay::validate(&serde_json::from_value(saved).unwrap())?;
        // The first actor sees the same board and random stream in each control.
        let opening = game.events[0].roots();
        assert_eq!(opening, controls[i][i].events[0].roots());
        assert_ne!(opening, controls[1 - i][i].events[0].roots());
    }
    Ok(())
}

/// A complete-move opponent with no neural evaluator or process dependency.
struct Pass;

impl Engine for Pass {
    fn protocol(&self) -> &'static str {
        "test"
    }
    fn model(&self) -> &str {
        "pass"
    }
    fn bind(&self, _: GameMetadata<'_>) -> Result<Box<dyn Player + '_>> {
        Ok(Box::new(Pass))
    }
    fn finish(self: Box<Self>) -> Result<()> {
        Ok(())
    }
}

impl Player for Pass {
    fn choose<'a>(&'a self, turn: Turn<'a>) -> LocalBoxFuture<'a, Result<Reply>> {
        assert!(turn.history.len() >= 2);
        assert_eq!(turn.history.len() % 2, turn.actor.index());
        Box::pin(async {
            Ok(Reply {
                selections: vec![],
                visits: 3,
            })
        })
    }
}

#[test]
fn mixed_pair_replays_both_colors_and_checks_external_visits() -> Result<()> {
    let mut options =
        game_options("match --against random --games 2 --visits 3 --opening 2 --seed 431");
    let mut go: Value =
        serde_json::from_str(include_str!("../../../../training/go-benchmark.json")).unwrap();
    go["board"]["source"] = json!("rectB(4, 4);");
    options.pool = parse_pool(go)?;
    let mut round = driver::Round::new(options)?;
    round.players[1] = Service::External(Box::new(Pass));
    for seats in [[0, 1], [1, 0]] {
        let mut game = run_builtin(&round);
        assert_eq!(game.seat_players, seats);
        assert_eq!(game.samples(), 0);
        assert!(game.searches[1] > 0);
        assert_eq!(game.visits[1], game.searches[1] * 3);
        replay::validate(&game)?;
        let decision = game
            .events
            .iter_mut()
            .filter_map(|event| event.trace.as_mut())
            .find_map(|trace| match trace {
                record::MoveTrace::External { visits } => Some(visits),
                _ => None,
            })
            .unwrap();
        *decision -= 1;
        game.visits[1] -= 1;
        assert!(replay::validate(&game).unwrap_err().contains("budget"));
    }
    Ok(())
}
