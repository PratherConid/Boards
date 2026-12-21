//! Check conditional visits against each exact parent, before playing the
//! event. Rule ply can differ from displayed ply during a pending move.
use super::{
    record::{Decision, Event, Record, Teacher},
    targets,
};
use crate::{
    ai::{selfplay::Weights, Evaluate, Utility},
    event::RuleEvent,
    game::Position,
    moves::Choice,
    Id, Result,
};
use std::collections::BTreeSet;

pub struct Audit<'a, G: Evaluate> {
    record: &'a Record,
    utility: &'a G::Utility,
    consumed: usize,
    searches: Vec<u64>,
    visits: Vec<u64>,
}

impl<'a, G: Evaluate> Audit<'a, G> {
    pub fn new(record: &'a Record, utility: &'a G::Utility) -> Self {
        Self {
            record,
            utility,
            consumed: 0,
            searches: vec![0; record.teachers.len()],
            visits: vec![0; record.teachers.len()],
        }
    }

    pub fn finish(&self) -> Result<()> {
        if self.consumed != self.record.examples.len()
            || self.searches != self.record.searches
            || self.visits != self.record.visits
        {
            return Err("Extra examples or incorrect search totals.".into());
        }
        Ok(())
    }

    pub fn advance(
        &mut self,
        game: &G,
        p: &Position<G::State>,
        node: usize,
        event: &Event,
        visit: impl FnMut(&targets::Example, Weights, &[usize]) -> Result<()>,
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
                let labelled = self.decision(game, p, node, &trace.decision, &choice, &path)?;
                self.path(game, p, node, &path, labelled, visit)?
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
        path: &[usize],
    ) -> Result<bool> {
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
        } else if let Teacher::Mcts { .. } = &r.teachers[k] {
            let Decision::Search {
                full,
                inherited,
                outcomes,
                added,
                sampled,
            } = decision
            else {
                return Err("Missing search details.".into());
            };
            let budget = r.plan.limit(*full)?;
            if *added == 0
                || training && *inherited != 0
                || matches!(budget, super::plan::Limit::Visits(n) if n != *added)
            {
                return Err("Incorrect search budget.".into());
            }
            let estimate = self.utility.predict(game, p, outcomes.clone())?;
            if estimate.targets() != outcomes {
                return Err("Search values contradict the recorded position.".into());
            }
            self.searches[k] += 1;
            self.visits[k] += u64::from(*added);
            let total = u64::from(*added);
            if training {
                check_sampling(game, p, sampled, path, total)?;
            } else if !sampled.is_empty() {
                return Err("Unexpected move sampling.".into());
            }
            return Ok(training && *full);
        } else {
            Decision::Sample
        };
        if *decision != expected {
            return Err("Incorrect decision mode.".into());
        }
        Ok(false)
    }

    fn path(
        &mut self,
        game: &G,
        p: &Position<G::State>,
        node: usize,
        path: &[usize],
        labelled: bool,
        mut visit: impl FnMut(&targets::Example, Weights, &[usize]) -> Result<()>,
    ) -> Result<()> {
        let start = self.consumed;
        let samples = match self.record.events[node].trace.as_ref().map(|t| &t.decision) {
            Some(Decision::Search { sampled, .. }) => sampled.as_slice(),
            _ => &[],
        };
        for (step, &selected) in path.iter().enumerate() {
            let draft = &path[..step];
            let (legal, _) = game.inspect(p, draft).into_actions(game.info());
            if !legal.contains(&selected) {
                return Err("Illegal step in recorded path.".into());
            }
            if labelled && legal.len() > 1 {
                let row = self
                    .record
                    .examples
                    .get(self.consumed)
                    .ok_or("Missing policy row.")?;
                if row.node != node.into()
                    || row.ply != p.ply
                    || row.actor != p.actor
                    || !row
                        .draft
                        .iter()
                        .copied()
                        .eq(draft.iter().copied().map(Id::from))
                    || row.selected != selected.into()
                {
                    return Err("Policy does not follow the recorded path.".into());
                }
                if row.policy != targets::policy(samples, &row.draft, &legal) {
                    return Err("Policy mask or counts disagree with sampled paths.".into());
                }
                let weights = row.targets()?;
                if !row
                    .policy
                    .iter()
                    .zip(&weights)
                    .any(|(&(id, _), &(kept, _))| id == row.selected && kept > 0)
                {
                    return Err("Selected action has no play weight.".into());
                }
                visit(row, weights, draft)?;
                self.consumed += 1;
            }
        }
        let rows = &self.record.examples[start..self.consumed];
        if rows.iter().any(|r| r.weight != 1. / rows.len() as f32) {
            return Err("Incorrect decision weight.".into());
        }
        Ok(())
    }
}

fn check_sampling<G: Evaluate>(
    game: &G,
    p: &Position<G::State>,
    samples: &[(Vec<Id>, u32)],
    played: &[usize],
    total: u64,
) -> Result<()> {
    let mut seen = BTreeSet::new();
    let mut selected = false;
    let mut count = 0u64;
    let finish = game.info().finish();
    for (steps, visits) in samples {
        let path = Id::checked_offsets(steps, finish + 1).ok_or("Invalid sampled path.")?;
        if *visits == 0 || !seen.insert(steps) {
            return Err("Repeated or unvisited sampled path.".into());
        }
        if path.last() != Some(&finish) {
            return Err("Unfinished sampled move.".into());
        }
        game.decode(p, &path)?;
        // Decoding may canonicalize an unordered group of sites.
        selected |= path == played;
        count += u64::from(*visits);
    }
    if !selected || count != total {
        return Err("Invalid sampled move distribution.".into());
    }
    Ok(())
}
