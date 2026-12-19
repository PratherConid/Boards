//! Budget, random streams and record bookkeeping for one searched event.
use super::{
    record::{Decision, Record},
    streams::Streams,
    targets,
};
use crate::{
    ai::{scorer::Scorer, search::Rollouts, selfplay::TrainingRoot, Budget, Evaluate, Search},
    game::Position,
    moves::Choice,
    Id, Result,
};
use std::time::Instant;

pub(super) async fn search<G: Evaluate>(
    game: &G,
    p: &Position<G::State>,
    tree: &mut Search,
    evaluator: &mut Scorer<G>,
    streams: &Streams,
    record: &mut Record,
) -> Result<(Choice, Decision)> {
    let start = Instant::now();
    let node = record.events.len();
    let id = Id::from(node);
    let plan = &record.plan;
    let full = plan.exploration.is_none()
        || streams.game("budget", node).fraction() >= plan.cheap_probability;
    let visits = if full { plan.visits } else { plan.cheap_visits };
    let budget = Budget::new(
        if plan.time_ms.is_some() {
            u32::MAX
        } else {
            visits
        },
        plan.time_ms,
    );
    let mut rng = streams.game("search", node);
    let finish = game.info().finish();

    tree.start(game, id, p, &[], evaluator).await?;
    let inherited = tree.visits();
    let (choice, sampled) = if let Some(settings) = &plan.exploration {
        let root = TrainingRoot::start(
            tree,
            settings,
            full,
            p.ply,
            game.info().board.len(),
            &mut streams.game("exploration", node),
        );
        let mut rollouts = Rollouts {
            budget,
            rng: &mut rng,
            root,
        };
        tree.run(game, p, &mut rollouts, evaluator).await?;
        let play = rollouts.root.finish(
            tree,
            &evaluator.policy,
            finish,
            &mut streams.game("sampling", node),
        )?;
        if full {
            record.examples.extend(targets::examples(
                game,
                p,
                id,
                &play.choice,
                &play.sampled,
                play.evidence,
            ));
        }
        (play.choice, play.sampled)
    } else {
        tree.run(game, p, &mut Rollouts::new(budget, &mut rng), evaluator)
            .await?;
        (tree.candidates(finish)?[0].choice.clone(), vec![])
    };

    let added = tree.visits() - inherited;
    let values = tree.nodes[0].values.clone();
    if plan.exploration.is_some() {
        // Only paired matches promote search statistics. Keep the evaluator
        // and its prediction cache alive in either mode.
        tree.clear();
    }
    let k = record.seat_players[p.actor.index()];
    record.searches[k] += 1;
    record.visits[k] += u64::from(added);
    record.latency_us[k].push(start.elapsed().as_micros() as u64);
    Ok((
        choice,
        Decision::Search {
            full,
            inherited,
            added,
            values,
            sampled,
        },
    ))
}
