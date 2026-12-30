//! Choose a search budget from the decisions already made in this game.
//! Replay uses the same calculation on the prefix before each recorded action.
use super::{
    plan::{Limit, Sampling, SearchPlan},
    record::{Event, Record, Root},
};
use crate::{ai::pairwise, Result};

pub(super) struct Allocation {
    pub limit: Limit,
    pub weight: f64,
}

impl Record {
    pub(super) fn allocation(
        &self,
        node: usize,
        pending: &[Root],
        full: bool,
    ) -> Result<Allocation> {
        let SearchPlan::SelfPlay(plan) = &self.plan else {
            if !full {
                return Err("A match cannot use a cheap search.".into());
            }
            return Ok(Allocation {
                limit: self.plan.match_limit()?,
                weight: 0.,
            });
        };
        if (full && plan.cheap_probability == 1.) || (!full && plan.cheap_probability == 0.) {
            return Err("Search mode disagrees with the plan.".into());
        }
        if !full {
            return Ok(Allocation {
                limit: Limit::Visits(plan.cheap_visits),
                weight: plan.sampling.cheap_search_target_weight,
            });
        }
        let recent = self.events[..node]
            .iter()
            .flat_map(Event::roots)
            .chain(pending)
            .rev()
            .map(|root| root.pairwise_ahead.as_slice());
        Ok(plan
            .sampling
            .full_search(plan.visits, self.seat_players.len(), recent))
    }
}

impl Sampling {
    fn full_search<'a>(
        &self,
        visits: u32,
        seats: usize,
        mut recent: impl Iterator<Item = &'a [f32]>,
    ) -> Allocation {
        let full = Allocation {
            limit: Limit::Visits(visits),
            weight: 1.,
        };
        if !self.reduce_visits || seats < 2 {
            return full;
        }
        // The same seat must lead throughout. For two seats this is exactly
        // KataGo's max(min(winLoss), -max(winLoss)) in a fixed perspective.
        let mut minima = vec![1.0_f32; seats];
        for _ in 0..self.reduce_visits_threshold_lookback {
            let Some(pairs) = recent.next() else {
                return full;
            };
            for (low, value) in minima.iter_mut().zip(pairwise::advantages(seats, pairs)) {
                *low = low.min(value);
            }
        }
        let lead = f64::from(minima.into_iter().fold(0., f32::max));
        let threshold = self.reduce_visits_threshold;
        if lead <= threshold {
            return full;
        }
        let reduction = ((lead - threshold) / (1. - threshold)).powi(2);
        let budget = f64::from(visits)
            + reduction * (f64::from(self.reduced_visits_min) - f64::from(visits));
        Allocation {
            limit: Limit::Visits(budget.round() as u32),
            weight: 1. + reduction * (self.reduced_visits_weight - 1.),
        }
    }
}

#[test]
fn reduction_needs_the_same_leader_and_uses_the_weakest_recent_margin() {
    let settings = Sampling::new(100);
    let turn =
        |recent: &[[f32; 3]]| settings.full_search(600, 2, recent.iter().map(|p| p.as_slice()));
    let win = [1., 0., 0.];
    let loss = [0., 0., 1.];
    assert_eq!(turn(&[win; 2]).limit, Limit::Visits(600));
    assert_eq!(turn(&[loss, win, win]).limit, Limit::Visits(600));
    let half = turn(&[win, [0.975, 0., 0.025], win]);
    assert_eq!(half.limit, Limit::Visits(475));
    assert!((half.weight - 0.775).abs() < 1e-6);
    let decided = turn(&[loss, loss, loss, win]);
    assert_eq!(decided.limit, Limit::Visits(100));
    assert!((decided.weight - 0.1).abs() < 1e-7);
}
