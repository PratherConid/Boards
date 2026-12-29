//! One player binding per game. A player supplies a complete decision, while
//! the game loop owns rule transitions and automatic events.
use super::{
    external,
    plan::SearchPlan,
    record::{Decision, Record},
    streams::Streams,
    weighting::Candidates,
};
use crate::{
    ai::{
        scorer::Scorer, search::Rollouts, selfplay::TrainingRoot, utility::SearchSettings,
        Evaluate, MoveSampler, Search,
    },
    game::Position,
    moves::Choice,
    Result,
};
use std::time::Instant;

pub(super) enum Strategy<'a, G: Evaluate> {
    Mcts {
        evaluator: Scorer<G>,
        settings: SearchSettings<G>,
    },
    Sample(&'static MoveSampler<G>),
    External(Box<dyn external::Player + 'a>),
}

impl<G: Evaluate> Strategy<'_, G> {
    pub async fn choose(
        &mut self,
        game: &G,
        p: &Position<G::State>,
        streams: &Streams,
        record: &mut Record,
        candidates: &mut Candidates,
    ) -> Result<(Choice, Decision)> {
        let start = Instant::now();
        let (choice, decision) = match self {
            Self::Sample(sampler) => (
                (sampler.pick)(
                    game,
                    p,
                    &[],
                    &mut streams.game("sample", record.events.len()),
                )?,
                Decision::Sample,
            ),
            Self::Mcts {
                evaluator,
                settings,
            } => search(game, p, settings, evaluator, streams, record, candidates).await?,
            Self::External(player) => {
                let turn = external::Turn {
                    actor: p.actor,
                    history: &mut record.events.iter().map(|event| &event.rule),
                };
                let mut reply = player.choose(turn).await?;
                record.plan.match_limit()?.check_visits(reply.visits)?;
                reply.selections.push(game.info().finish());
                let choice = game.decode(p, &reply.selections).map_err(|e| {
                    format!(
                        "External player returned an illegal move at ply {}: {e}",
                        p.ply
                    )
                })?;
                (
                    choice,
                    Decision::External {
                        visits: reply.visits,
                    },
                )
            }
        };
        if let Some((_, visits)) = decision.budget() {
            record.searched(record.seat_players[p.actor.index()], visits, start);
        }
        Ok((choice, decision))
    }
}

async fn search<G: Evaluate>(
    game: &G,
    p: &Position<G::State>,
    settings: &SearchSettings<G>,
    evaluator: &mut Scorer<G>,
    streams: &Streams,
    record: &Record,
    candidates: &mut Candidates,
) -> Result<(Choice, Decision)> {
    let node = record.events.len();
    let plan = &record.plan;
    let full = match plan {
        SearchPlan::SelfPlay(s) => streams.game("budget", node).fraction() >= s.cheap_probability,
        SearchPlan::PairedMatch { .. } => true,
    };
    let turn = record.turn(node, full)?;
    let budget = turn.limit.budget();
    let mut rng = streams.game("search", node);
    let finish = game.info().finish();

    let mut search = Search::start(game, p, vec![], plan.puct(), settings, evaluator).await?;
    let (choice, policies) = if let SearchPlan::SelfPlay(s) = plan {
        let root = TrainingRoot::start(
            &mut search.tree,
            &s.exploration,
            full || turn.weight > 0.,
            p.ply,
            game.info().board.len(),
            &mut streams.game("exploration", node),
        );
        let mut rollouts = Rollouts {
            budget,
            rng: &mut rng,
            root,
        };
        search.run(game, p, &mut rollouts, evaluator).await?;
        let play =
            rollouts
                .root
                .finish(&search.tree, game, p, &mut streams.game("sampling", node))?;
        let weight = if play.policies.is_empty() {
            0.
        } else {
            turn.weight
        };
        candidates.push(node, weight, play.prediction, play.policy_surprise);
        (play.choice, play.policies)
    } else {
        search
            .run(game, p, &mut Rollouts::new(budget, &mut rng), evaluator)
            .await?;
        (search.tree.candidates(finish)?[0].choice.clone(), vec![])
    };

    let visits = search.tree.visits();
    turn.limit.check_visits(visits)?;
    let estimate = &search.tree.nodes[0].estimate;
    let pairwise_ahead = estimate.pairwise_ahead.clone();
    let scores = estimate
        .scores
        .as_ref()
        .filter(|_| candidates.record_scores)
        .map(|values| values.iter().map(|&x| x as f32).collect::<Vec<_>>());
    if scores.iter().flatten().any(|v| !v.is_finite()) {
        return Err("Search score exceeds the training tensor range.".into());
    }
    Ok((
        choice,
        Decision::Search {
            full,
            visits,
            pairwise_ahead,
            scores,
            copies: 0,
            policies,
        },
    ))
}
