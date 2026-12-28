//! Validate each policy against the legal choices at the played prefix.
//! Root search statistics have already served their purpose at this point.
use super::{
    plan::SearchPlan,
    record::{Decision, Event, Record, Teacher},
    weighting::CopyBudget,
};
use crate::{
    ai::{Evaluate, Forecast, Utility},
    event::RuleEvent,
    game::Position,
    moves::Choice,
    Id, Result,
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
            copies: CopyBudget::new(record.events.len()),
        })
    }

    pub fn finish(&self) -> Result<()> {
        if self.searches != self.record.searches || self.visits != self.record.visits {
            return Err("Incorrect search totals.".into());
        }
        Ok(())
    }

    /// Visit every non-forced action once, even if the search was not sampled.
    /// Only sampled searches supply a policy for the prefix.
    pub fn advance(
        &mut self,
        game: &G,
        p: &Position<G::State>,
        node: usize,
        event: &Event,
        mut visit: impl FnMut(&[usize], usize, Vec<usize>, Option<&[f32]>) -> Result<()>,
    ) -> Result<Position<G::State>> {
        let applied = event.rule.apply(game, p, None)?;
        match (&event.rule, &event.trace) {
            (RuleEvent::Move { r#move, .. }, Some(trace)) => {
                if trace.ply != p.ply {
                    return Err("Wrong rule ply.".into());
                }
                let path = Id::checked_offsets(&trace.path, game.info().finish() + 1)
                    .ok_or("Invalid action ID.")?;
                let choice = game.decode(p, &path)?;
                if choice.r#move != *r#move {
                    return Err("Selection path and structured move disagree.".into());
                }
                let labelled = !trace.decision.policies().is_empty();
                let mut policies = trace.decision.policies().iter();
                let mut has_choice = false;
                for (step, selected) in path.iter().enumerate() {
                    let draft = &path[..step];
                    let (legal, _) = game.inspect(p, draft).into_actions(game.info());
                    let slot = legal
                        .iter()
                        .position(|id| id == selected)
                        .ok_or("Illegal step in recorded path.")?;
                    if legal.len() == 1 {
                        continue;
                    }
                    has_choice = true;
                    let policy = if labelled {
                        let policy = policies.next().ok_or("Missing policy target.")?;
                        validate_policy(policy, legal.len(), slot)?;
                        Some(policy.as_ref())
                    } else {
                        None
                    };
                    visit(draft, *selected, legal, policy)?;
                }
                if policies.next().is_some() {
                    return Err("Unexpected policy target.".into());
                }
                self.decision(game, p, node, &trace.decision, &choice, has_choice)?;
            }
            (RuleEvent::Move { .. }, None) | (_, Some(_)) => {
                return Err("Missing or unexpected move trace.".into())
            }
            (RuleEvent::Chance { .. }, None) => (),
            _ if node < self.record.branch_length => (),
            _ => return Err("Unexpected terminal event.".into()),
        };
        Ok(applied.position)
    }

    fn decision(
        &mut self,
        game: &G,
        p: &Position<G::State>,
        node: usize,
        decision: &Decision,
        choice: &Choice,
        has_choice: bool,
    ) -> Result<()> {
        let r = self.record;
        let training = !r.plan.paired();
        let k = r.seat_players[p.actor.index()];
        let expected = if node < r.branch_length {
            Decision::Recorded
        } else if matches!(
            r.events[node].rule,
            RuleEvent::Move {
                automatic: true,
                ..
            }
        ) {
            Decision::Forced
        } else if p.ply < r.plan.opening() {
            Decision::Opening
        } else if let Some(recovery) = game.recovery_move(p) {
            if recovery.r#move != choice.r#move {
                return Err("Wrong recovery move.".into());
            }
            Decision::Recovery
        } else if matches!(r.teachers[k], Teacher::Sample { .. }) {
            Decision::Sample
        } else {
            match (&r.teachers[k], decision) {
                (Teacher::External { .. }, Decision::External { .. }) => {}
                (
                    Teacher::Mcts { .. },
                    Decision::Search {
                        inherited,
                        pairwise_ahead,
                        scores,
                        copies,
                        policies,
                        ..
                    },
                ) => {
                    if training && *inherited != 0 {
                        return Err("Incorrect search budget.".into());
                    }
                    if !training && *copies != 0 {
                        return Err("A match cannot supply training samples.".into());
                    }
                    if (*copies == 0) != policies.is_empty() {
                        return Err("Training sample count and policy targets disagree.".into());
                    }
                    let estimate = self.objectives[k].project(
                        game,
                        p,
                        Forecast {
                            pairwise_ahead: pairwise_ahead.clone(),
                            scores: scores.iter().copied().map(f64::from).collect(),
                            ..Forecast::default()
                        },
                    )?;
                    if &estimate.pairwise_ahead != pairwise_ahead {
                        return Err("Pairwise predictions contradict the recorded position.".into());
                    }
                }
                _ => return Err("Decision does not match the recorded player.".into()),
            }
            let (full, added) = decision.budget().ok_or("Missing search details.")?;
            let turn = r.turn(node, full)?;
            turn.limit.check_visits(added)?;
            self.searches[k] += 1;
            self.visits[k] += u64::from(added);
            if let SearchPlan::SelfPlay(plan) = r.plan {
                if has_choice {
                    plan.sampling
                        .check_copies(turn.weight, decision.copies(), &mut self.copies)?;
                }
            }
            return Ok(());
        };
        if *decision != expected {
            return Err("Incorrect decision mode.".into());
        }
        Ok(())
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
