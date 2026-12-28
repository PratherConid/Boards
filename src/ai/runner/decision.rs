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
    ai::{scorer::Scorer, search::Rollouts, selfplay::TrainingRoot, Evaluate, MoveSampler, Search},
    game::Position,
    moves::Choice,
    Id, Result,
};
use std::time::Instant;

pub(super) enum Strategy<'a, G: Evaluate> {
    Mcts {
        evaluator: Scorer<G>,
        tree: Box<Search>,
    },
    Sample(&'static MoveSampler<G>),
    External(Box<dyn external::Player + 'a>),
}

impl<G: Evaluate> Strategy<'_, G> {
    pub fn tree(&mut self) -> Option<&mut Search> {
        match self {
            Self::Mcts { tree, .. } => Some(tree),
            Self::Sample(_) | Self::External(_) => None,
        }
    }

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
            Self::Mcts { evaluator, tree } => {
                search(game, p, tree, evaluator, streams, record, candidates).await?
            }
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
    tree: &mut Search,
    evaluator: &mut Scorer<G>,
    streams: &Streams,
    record: &Record,
    candidates: &mut Candidates,
) -> Result<(Choice, Decision)> {
    let node = record.events.len();
    let id = Id::from(node);
    let plan = record.plan;
    let full = match plan {
        SearchPlan::SelfPlay(s) => streams.game("budget", node).fraction() >= s.cheap_probability,
        SearchPlan::PairedMatch { .. } => true,
    };
    let turn = record.turn(node, full)?;
    let budget = turn.limit.budget();
    let mut rng = streams.game("search", node);
    let finish = game.info().finish();

    tree.start(game, id, p, &[], plan.puct(), evaluator).await?;
    let inherited = tree.visits();
    let (choice, policies) = if let SearchPlan::SelfPlay(s) = plan {
        let root = TrainingRoot::start(
            tree,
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
        tree.run(game, p, &mut rollouts, evaluator).await?;
        let play = rollouts
            .root
            .finish(tree, game, p, &mut streams.game("sampling", node))?;
        let weight = if play.policies.is_empty() {
            0.
        } else {
            turn.weight
        };
        candidates.push(node, weight, play.prediction, play.policy_surprise);
        (play.choice, play.policies)
    } else {
        tree.run(game, p, &mut Rollouts::new(budget, &mut rng), evaluator)
            .await?;
        (tree.candidates(finish)?[0].choice.clone(), vec![])
    };

    let added = tree.visits() - inherited;
    turn.limit.check_visits(added)?;
    let estimate = &tree.nodes[0].estimate;
    let pairwise_ahead = estimate.pairwise_ahead.clone();
    let scores = estimate
        .scores
        .as_ref()
        .filter(|_| candidates.record_scores)
        .map(|values| values.iter().map(|&x| x as f32).collect::<Vec<_>>());
    if scores.iter().flatten().any(|v| !v.is_finite()) {
        return Err("Search score exceeds the training tensor range.".into());
    }
    if !plan.paired() {
        // Only paired matches promote search statistics across moves.
        tree.clear();
    }
    Ok((
        choice,
        Decision::Search {
            full,
            inherited,
            added,
            pairwise_ahead,
            scores,
            copies: 0,
            policies,
        },
    ))
}
