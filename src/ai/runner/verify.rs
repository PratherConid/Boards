//! Validate each policy against the legal choices at the played prefix.
//! Root search statistics have already served their purpose at this point.
use super::{
    plan::SearchPlan,
    record::{MoveTrace, Record, Root, Teacher},
    weighting::CopyBudget,
};
use crate::{
    ai::{Evaluate, Utility},
    event::RuleEvent,
    game::Position,
    moves::{ActionPoint, Choice, MoveInput},
    Result,
};

pub struct Audit<'a, G: Evaluate> {
    record: &'a Record,
    objectives: Vec<G::Utility>,
    searches: Vec<u64>,
    visits: Vec<u64>,
    copies: CopyBudget,
}

impl<'a, G: Evaluate> Audit<'a, G> {
    pub fn new(record: &'a Record, utility: &G::Utility) -> Result<Self> {
        let mut objectives = vec![utility.clone(); record.teachers.len()];
        for (objective, teacher) in objectives.iter_mut().zip(&record.teachers) {
            if let Teacher::Mcts {
                model,
                model_utility: Some(settings),
                ..
            } = teacher
            {
                if !record.plan.paired() || model.is_none() {
                    return Err("Only a match model can have a separate utility.".into());
                }
                *objective = G::Utility::read(settings)?;
                if *settings != objective.settings() {
                    return Err("Incomplete match model utility settings.".into());
                }
            }
        }
        Ok(Self {
            record,
            objectives,
            searches: vec![0; record.teachers.len()],
            visits: vec![0; record.teachers.len()],
            copies: CopyBudget::new(record.roots().count()),
        })
    }

    pub fn finish(&self) -> Result<()> {
        if self.searches != self.record.searches || self.visits != self.record.visits {
            return Err("Incorrect search totals.".into());
        }
        Ok(())
    }

    /// Replay the rules and consume exactly one saved root at each choice.
    pub fn advance(
        &mut self,
        game: &G,
        p: &Position<G::State>,
        node: usize,
        visit: impl FnMut(ActionPoint, &Root) -> Result<()>,
    ) -> Result<Position<G::State>> {
        let r = self.record;
        let event = &r.events[node];
        let applied = event.rule.apply(game, p, None)?;
        let (played, automatic, trace) = match (&event.rule, &event.trace) {
            (
                RuleEvent::Move {
                    r#move, automatic, ..
                },
                Some(trace),
            ) => (r#move, *automatic, trace),
            (RuleEvent::Chance { .. }, None) => return Ok(applied.position),
            (RuleEvent::Move { .. }, None) | (_, Some(_)) => {
                return Err("Missing or unexpected move trace.".into())
            }
            _ if node < r.branch_length => return Ok(applied.position),
            _ => return Err("Unexpected terminal event.".into()),
        };
        let k = r.seat_players[p.actor.index()];
        let expected = if node < r.branch_length {
            MoveTrace::Recorded
        } else if automatic {
            MoveTrace::Forced
        } else if p.ply < r.plan.opening() {
            MoveTrace::Opening
        } else if let Some(recovery) = game.recovery_move(p) {
            if recovery.r#move != *played {
                return Err("Wrong recovery move.".into());
            }
            MoveTrace::Recovery
        } else {
            match (&r.teachers[k], trace) {
                (Teacher::Sample { .. }, _) => MoveTrace::Sample,
                (Teacher::External { .. }, MoveTrace::External { visits }) => {
                    r.plan.match_limit()?.check_visits(*visits)?;
                    self.searched(k, *visits);
                    return Ok(applied.position);
                }
                (Teacher::Mcts { .. }, MoveTrace::Mcts { .. }) => {
                    let choice = self.check_roots(game, p, node, k, visit)?;
                    if choice.r#move != *played {
                        return Err("Search actions and structured move disagree.".into());
                    }
                    return Ok(applied.position);
                }
                _ => return Err("Decision does not match the recorded player.".into()),
            }
        };
        if *trace != expected {
            return Err("Incorrect decision mode.".into());
        }
        Ok(applied.position)
    }

    fn check_roots(
        &mut self,
        game: &G,
        p: &Position<G::State>,
        node: usize,
        k: usize,
        mut visit: impl FnMut(ActionPoint, &Root) -> Result<()>,
    ) -> Result<Choice> {
        let r = self.record;
        let roots = r.events[node].roots();
        let mut path = vec![];
        for (i, root) in roots.iter().enumerate() {
            let MoveInput::Select(point) = game.next_action(p, path)? else {
                return Err("Unexpected search after move completion.".into());
            };
            let action = root
                .action
                .checked(game.info().finish() + 1)
                .ok_or("Invalid action ID.")?;
            let slot = point
                .legal
                .iter()
                .position(|&id| id == action)
                .ok_or("Illegal action at search root.")?;
            let allocation = r.allocation(node, &roots[..i], root.full)?;
            allocation.limit.check_visits(root.visits)?;
            self.objectives[k].validate_search(
                game,
                p,
                &root.pairwise_ahead,
                root.scores.as_deref(),
            )?;
            self.searched(k, root.visits);
            path = point.prefix.clone();
            path.push(action);
            if let SearchPlan::SelfPlay(plan) = &r.plan {
                validate_policy(&root.policy, point.legal.len(), slot)?;
                plan.sampling.check_copies(
                    allocation.weight,
                    root.copies as usize,
                    &mut self.copies,
                )?;
                visit(point, root)?;
            } else if root.copies != 0 || !root.policy.is_empty() {
                return Err("A match cannot supply training samples.".into());
            }
        }
        match game.next_action(p, path)? {
            MoveInput::Complete(choice) => Ok(choice),
            MoveInput::Select(_) => Err("Missing search for a non-forced action.".into()),
        }
    }

    fn searched(&mut self, player: usize, visits: u32) {
        self.searches[player] += 1;
        self.visits[player] += u64::from(visits);
    }
}

fn validate_policy(policy: &[f32], legal: usize, selected: usize) -> Result<()> {
    if policy.len() != legal {
        return Err("Policy length disagrees with the legal actions.".into());
    }
    // Each probability was rounded once from a normalized f64. Summing
    // in f64 avoids an error that grows with the number of legal actions.
    let sum = policy.iter().map(|&p| f64::from(p)).sum::<f64>();
    if policy.iter().any(|p| !(0.0..=1.0).contains(p)) || (sum - 1.).abs() > f64::from(f32::EPSILON)
    {
        return Err("Invalid policy probabilities.".into());
    }
    if policy[selected] == 0. {
        return Err("Played action has zero policy probability.".into());
    }
    Ok(())
}
