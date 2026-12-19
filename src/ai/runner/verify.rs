//! Check conditional visits against each exact parent, before playing the
//! event. Rule ply can differ from displayed ply during a pending move.
use super::{
    record::{Decision, Record, Teacher},
    targets::Example,
};
use crate::{ai::Evaluate, game::Position, moves::Choice, Id, Result};
use std::collections::{BTreeMap, BTreeSet};

pub struct Audit<'a> {
    pub record: &'a Record,
    pub offset: usize,
    searches: Vec<u64>,
    visits: Vec<u64>,
}

impl<'a> Audit<'a> {
    pub fn new(record: &'a Record) -> Self {
        Self {
            record,
            offset: 0,
            searches: vec![0; record.teachers.len()],
            visits: vec![0; record.teachers.len()],
        }
    }

    pub fn finish(&self) -> Result<()> {
        if self.offset != self.record.examples.len()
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
    ) -> Result<Option<u64>> {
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
        } else if let Teacher::Mcts { policy, .. } = &r.teachers[k] {
            let Decision::Search {
                full,
                inherited,
                inherited_complete,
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
                || inherited_complete > inherited
                || (r.plan.time_ms.is_none() && *added != budget)
                || !*full && (!training || r.plan.cheap_probability == 0.)
            {
                return Err("Incorrect search budget.".into());
            }
            self.searches[k] += 1;
            self.visits[k] += u64::from(*added);
            let total = u64::from(*inherited) + u64::from(*added);
            if training && policy.sample(p.ply, game.info().board.len()) {
                let completed = u64::from(*inherited_complete) + u64::from(*added);
                check_sampling(game, p, sampled, choice, completed, total)?;
            } else if !sampled.is_empty() {
                return Err("Unexpected move sampling.".into());
            }
            return Ok((training && *full).then_some(total));
        } else {
            Decision::Sample
        };
        if *decision != expected {
            return Err("Incorrect decision mode.".into());
        }
        Ok(None)
    }

    pub fn path<G: Evaluate>(
        &mut self,
        game: &G,
        p: &Position<G::State>,
        node: usize,
        path: &[usize],
        visits: Option<u64>,
    ) -> Result<()> {
        let start = self.offset;
        let mut incoming = visits;
        let (samples, inherited) = match &self.record.events[node] {
            super::record::Event::Move {
                decision:
                    Decision::Search {
                        sampled, inherited, ..
                    },
                ..
            } => (sampled.as_slice(), *inherited),
            _ => (&[][..], 0),
        };
        for (step, &selected) in path.iter().enumerate() {
            let draft = &path[..step];
            let choices = game.inspect(p, draft);
            let mut legal = choices.next;
            if choices.complete.is_some() {
                legal.push(game.info().finish());
            }
            if !legal.contains(&selected) {
                return Err("Illegal step in recorded path.".into());
            }
            if let Some(total) = incoming {
                if legal.len() > 1 {
                    let row = self
                        .record
                        .examples
                        .get(self.offset)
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
                    incoming = Some(check_policy(row, &legal, total, inherited)?);
                    if !samples.is_empty() {
                        let mut by_action = BTreeMap::new();
                        for (path, count) in samples {
                            if let Some((action, _)) = path
                                .strip_prefix(row.draft.as_slice())
                                .and_then(|s| s.split_first())
                            {
                                *by_action.entry(*action).or_insert(0u64) += u64::from(*count);
                            }
                        }
                        if row.policy.iter().any(|(action, raw, _)| {
                            by_action.get(action).copied().unwrap_or(0) != u64::from(*raw)
                        }) {
                            return Err("Policy counts disagree with sampled paths.".into());
                        }
                    }
                    self.offset += 1;
                }
            }
        }
        let rows = &self.record.examples[start..self.offset];
        if rows.iter().any(|r| r.weight != 1. / rows.len() as f32) {
            return Err("Incorrect decision weight.".into());
        }
        Ok(())
    }
}

fn check_policy(row: &Example, legal: &[usize], incoming: u64, inherited: u32) -> Result<u64> {
    if !row
        .policy
        .iter()
        .map(|x| x.0)
        .eq(legal.iter().copied().map(Id::from))
    {
        return Err("Policy mask differs from legal actions.".into());
    }
    let mut selected = 0;
    let mut total = 0;
    let mut mass = 0;
    if !row.valid_pruning() {
        return Err("Adjusted visits disagree with the root overrides.".into());
    }
    for &(action, raw, adjusted) in &row.policy {
        if action == row.selected {
            selected = u64::from(raw);
        }
        total += u64::from(raw);
        mass += u64::from(adjusted);
    }
    // A reused node can have one prior visit as an unexpanded leaf.
    if selected == 0 || mass == 0 || total > incoming || incoming - total > u64::from(inherited > 0)
    {
        return Err("Invalid selected visits or policy mass.".into());
    }
    if row.inherited > inherited
        || u64::from(row.inherited) > total
        || (row.draft.is_empty() && incoming - total != u64::from(inherited - row.inherited))
    {
        return Err("Incorrect inherited policy visits.".into());
    }
    Ok(selected)
}

fn check_sampling<G: Evaluate>(
    game: &G,
    p: &Position<G::State>,
    samples: &[(Vec<Id>, u32)],
    choice: &Choice,
    complete: u64,
    total: u64,
) -> Result<()> {
    let mut seen = BTreeSet::new();
    let mut selected = false;
    let mut counts = [0u64; 2];
    let finish = game.info().finish();
    for (steps, visits) in samples {
        let path = Id::checked_offsets(steps, finish + 1).ok_or("Invalid sampled path.")?;
        if *visits == 0 || !seen.insert(steps) {
            return Err("Repeated or unvisited sampled path.".into());
        }
        if path.last() == Some(&finish) {
            selected |= game.decode(p, &path)?.r#move == choice.r#move;
            counts[0] += u64::from(*visits);
        } else {
            if *visits != 1
                || path
                    .iter()
                    .enumerate()
                    .any(|(i, step)| !game.inspect(p, &path[..i]).next.contains(step))
            {
                return Err("Invalid unfinished path.".into());
            }
            counts[1] += 1;
        }
    }
    if !selected || counts != [complete, total - complete] {
        return Err("Invalid sampled move distribution.".into());
    }
    Ok(())
}
