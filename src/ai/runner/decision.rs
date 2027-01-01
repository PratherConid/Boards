//! Each MCTS decision selects exactly one action. The game decides when
//! that input constitutes a complete move.
use super::{
    external,
    lineup::PlayerSearch,
    plan::SearchPlan,
    record::{MoveTrace, Record, Root},
    streams::Streams,
    weighting::Candidates,
};
use crate::{
    ai::{
        scorer::Scorer, search::Rollouts, selfplay::TrainingRoot, utility::SearchSettings,
        Evaluate, MoveSampler, Search,
    },
    frontier::{ActionPoint, MoveInput},
    game::Position,
    moves::Choice,
    Result,
};
use std::time::Instant;

pub(super) enum Strategy<'a, G: Evaluate> {
    Mcts {
        evaluator: Scorer<G>,
        settings: PlayerSearch<SearchSettings<G>>,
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
    ) -> Result<(Choice, MoveTrace)> {
        let player = record.seat_players[p.actor.index()];
        match self {
            Self::Sample(sampler) => Ok((
                (sampler.pick)(
                    game,
                    p,
                    &[],
                    &mut streams.game("sample", record.events.len()),
                )?,
                MoveTrace::Sample,
            )),
            Self::Mcts {
                evaluator,
                settings,
            } => {
                let mut turn = Turn {
                    streams,
                    record,
                    candidates,
                    roots: vec![],
                };
                let mut input = game.next_action(p, vec![])?;
                let choice = loop {
                    let (point, legal) = match input {
                        MoveInput::Complete(choice) => break choice,
                        MoveInput::Select(point, legal) => (point, legal),
                    };
                    let start = Instant::now();
                    let root = turn
                        .search(game, p, &point, legal, settings, evaluator)
                        .await?;
                    turn.record.searched(player, root.visits, start);
                    input = point.choose(game, p, root.action.index())?;
                    turn.roots.push(root);
                };
                Ok((choice, MoveTrace::Mcts { roots: turn.roots }))
            }
            Self::External(player_engine) => {
                let start = Instant::now();
                let turn = external::Turn {
                    actor: p.actor,
                    history: &mut record.events.iter().map(|event| &event.rule),
                };
                let mut reply = player_engine.choose(turn).await?;
                record.plan.match_limit()?.check_visits(reply.visits)?;
                reply.selections.push(game.info().finish());
                let choice = game.decode(p, &reply.selections).map_err(|e| {
                    format!(
                        "External player returned an illegal move at ply {}: {e}",
                        p.ply
                    )
                })?;
                record.searched(player, reply.visits, start);
                Ok((
                    choice,
                    MoveTrace::External {
                        visits: reply.visits,
                    },
                ))
            }
        }
    }
}

struct Turn<'a> {
    streams: &'a Streams,
    record: &'a mut Record,
    candidates: &'a mut Candidates,
    roots: Vec<Root>,
}

impl Turn<'_> {
    async fn search<G: Evaluate>(
        &mut self,
        game: &G,
        p: &Position<G::State>,
        point: &ActionPoint,
        legal: Vec<usize>,
        settings: &PlayerSearch<SearchSettings<G>>,
        evaluator: &mut Scorer<G>,
    ) -> Result<Root> {
        let record = &self.record;
        let streams = self.streams;
        let index = record.searches.iter().sum::<u64>() as usize;
        let plan = &record.plan;
        let full = match plan {
            SearchPlan::SelfPlay(s) => {
                streams.game("budget", index).fraction() >= s.cheap_probability
            }
            SearchPlan::PairedMatch { .. } => true,
        };
        let allocation = record.allocation(record.events.len(), &self.roots, full)?;
        let budget = allocation.limit.budget();
        let mut rng = streams.game("search", index);

        let mut search = Search::start(
            game,
            p,
            point,
            legal,
            settings.puct,
            &settings.utility,
            evaluator,
        )
        .await?;
        let (action, policy) = if let SearchPlan::SelfPlay(s) = plan {
            let root = TrainingRoot::start(
                &mut search.tree,
                &s.exploration,
                full || allocation.weight > 0.,
                p.ply,
                game.info().board.len(),
                &mut streams.game("exploration", index),
            );
            let mut rollouts = Rollouts {
                budget,
                rng: &mut rng,
                root,
            };
            search.run(game, p, &mut rollouts, evaluator).await?;
            let play = rollouts
                .root
                .finish(&search.tree, &mut streams.game("sampling", index))?;
            self.candidates
                .push(allocation.weight, play.prediction, play.policy_surprise);
            (play.action, play.policy)
        } else {
            search
                .run(game, p, &mut Rollouts::new(budget, &mut rng), evaluator)
                .await?;
            (search.tree.select(0., &mut rng)?, Box::default())
        };

        let visits = search.tree.visits();
        allocation.limit.check_visits(visits)?;
        let estimate = &search.tree.nodes[0].estimate;
        let pairwise_ahead = estimate.pairwise_ahead.clone();
        let scores = estimate
            .scores
            .as_ref()
            .filter(|_| self.candidates.record_scores)
            .map(|values| values.iter().map(|&x| x as f32).collect::<Vec<_>>());
        if scores.iter().flatten().any(|v| !v.is_finite()) {
            return Err("Search score exceeds the training tensor range.".into());
        }
        Ok(Root {
            action: action.into(),
            full,
            visits,
            pairwise_ahead,
            scores,
            copies: 0,
            policy,
        })
    }
}
