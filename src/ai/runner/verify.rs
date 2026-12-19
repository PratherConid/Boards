//! Check conditional visits against each exact parent, before playing the
//! event. Rule ply can differ from displayed ply during a pending move.
use super::{
    record::{Decision, Record, Teacher},
    targets,
};
use crate::{ai::Evaluate, game::Position, moves::Choice, Id, Result};
use std::collections::BTreeSet;

pub struct Audit<'a> {
    pub record: &'a Record,
    pub policies: Vec<crate::ai::selfplay::Weights>,
    searches: Vec<u64>,
    visits: Vec<u64>,
}

impl<'a> Audit<'a> {
    pub fn new(record: &'a Record) -> Self {
        Self {
            record,
            policies: Vec::with_capacity(record.examples.len()),
            searches: vec![0; record.teachers.len()],
            visits: vec![0; record.teachers.len()],
        }
    }

    pub fn finish(&self) -> Result<()> {
        if self.policies.len() != self.record.examples.len()
            || self.searches != self.record.searches
            || self.visits != self.record.visits
        {
            return Err("Extra examples or incorrect search totals.".into());
        }
        Ok(())
    }

    pub fn decision<G: Evaluate>(
        &mut self,
        game: &G,
        p: &Position<G::State>,
        node: usize,
        decision: &Decision,
        choice: &Choice,
        path: &[usize],
    ) -> Result<bool> {
        let r = self.record;
        let training = r.teachers.len() == 1;
        let k = r.seat_players[p.actor.index()];
        let forced = game.forced(p);
        if forced.as_ref().is_some_and(|m| *m != choice.r#move) {
            return Err("Wrong forced move.".into());
        }
        let expected = if node < r.branch_length {
            Decision::Recorded
        } else if forced.is_some() {
            Decision::Forced
        } else if p.ply < r.plan.opening {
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
                values,
                added,
                sampled,
            } = decision
            else {
                return Err("Missing search details.".into());
            };
            let budget = if *full {
                r.plan.visits
            } else {
                r.plan.cheap_visits
            };
            if *added == 0
                || training && *inherited != 0
                || (r.plan.time_ms.is_none() && *added != budget)
                || !*full && (!training || r.plan.cheap_probability == 0.)
                || *full && r.plan.cheap_probability == 1.
            {
                return Err("Incorrect search budget.".into());
            }
            if values.len() != game.info().seats.len()
                || values.iter().any(|v| !(-1.0..=1.).contains(v))
            {
                return Err("Invalid root search values.".into());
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

    pub fn path<G: Evaluate>(
        &mut self,
        game: &G,
        p: &Position<G::State>,
        node: usize,
        path: &[usize],
        labelled: bool,
    ) -> Result<()> {
        let start = self.policies.len();
        let samples = match &self.record.events[node] {
            super::record::Event::Move {
                decision: Decision::Search { sampled, .. },
                ..
            } => sampled.as_slice(),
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
                    .get(self.policies.len())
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
                self.policies.push(weights);
            }
        }
        let rows = &self.record.examples[start..self.policies.len()];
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
