use super::*;
use crate::game::GameMetadata;
use external::{Engine, Player, Reply, Turn};
use futures::future::LocalBoxFuture;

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
            .find_map(|trace| match &mut trace.decision {
                record::Decision::External { visits } => Some(visits),
                _ => None,
            })
            .unwrap();
        *decision -= 1;
        game.visits[1] -= 1;
        assert!(replay::validate(&game).unwrap_err().contains("budget"));
    }
    Ok(())
}
