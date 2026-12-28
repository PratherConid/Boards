//! KataGo's per-game surprise sampling. Keep predictions only while a game
//! is live. A saved decision needs its search result, count and one label.
use super::{
    game_record::Horizon,
    plan::{Sampling, SearchPlan},
    record::{Decision, Record},
};
use crate::{
    ai::{
        ports::horizons,
        selfplay::{kl_term, Play, PolicyTargets},
    },
    game::Sampler,
    moves::Choice,
    Result,
};

/// A base weight is at most one per event. Redistribution cannot increase
/// the total, and rounding adds less than one copy per decision. Enforce
/// both bounds before replay allocates space for the saved copies.
pub(super) struct CopyBudget {
    per_decision: usize,
    remaining: usize,
}

impl CopyBudget {
    pub(super) fn new(events: usize) -> Self {
        Self {
            per_decision: events,
            remaining: 2 * events,
        }
    }
}

impl Sampling {
    fn redistributes(&self) -> bool {
        self.policy_surprise_data_weight > 0. || self.value_surprise_data_weight > 0.
    }

    /// Only policy surprise can select a zero-weight decision. Without
    /// redistribution, stochastic rounding is the sole source of variation.
    pub(super) fn check_copies(
        &self,
        weight: f64,
        copies: usize,
        budget: &mut CopyBudget,
    ) -> Result<()> {
        let allowed = if !self.redistributes() {
            weight.floor() as usize..=weight.ceil() as usize
        } else if weight == 0. && self.policy_surprise_data_weight == 0. {
            0..=0
        } else {
            0..=budget.per_decision
        };
        if !allowed.contains(&copies) || copies > budget.remaining {
            return Err("Invalid training sample count.".into());
        }
        budget.remaining -= copies;
        Ok(())
    }
}

pub(super) struct Candidates {
    decisions: Vec<Candidate>,
    pub record_scores: bool,
}

struct Candidate {
    node: usize,
    policies: PolicyTargets,
    prediction: Vec<f32>,
    weight: f64,
    policy_surprise: f64,
    value_surprise: f64,
}

impl Candidates {
    pub fn new(record_scores: bool) -> Self {
        Self {
            decisions: vec![],
            record_scores,
        }
    }

    pub fn push(&mut self, node: usize, base: f64, play: Play) -> Choice {
        self.decisions.push(Candidate {
            node,
            prediction: play.prediction,
            weight: if play.policies.is_empty() { 0. } else { base },
            policy_surprise: play.policy_surprise,
            value_surprise: 0.,
            policies: play.policies,
        });
        play.choice
    }

    pub fn finish(
        mut self,
        record: &mut Record,
        sites: usize,
        terminal: &[f32],
        rng: &mut Sampler,
    ) {
        let SearchPlan::SelfPlay(plan) = record.plan else {
            return;
        };
        let settings = plan.sampling;
        if settings.value_surprise_data_weight > 0. && !terminal.is_empty() {
            // A zero horizon compares the prediction with this search alone.
            let coefficient = if settings.use_search_value_surprise {
                0.
            } else {
                horizons()
                    .iter()
                    .map(|(_, k)| *k)
                    .reduce(f64::min)
                    .expect("short TD horizon")
            };
            let mut target = Horizon::new(sites, coefficient, terminal);
            for candidate in self.decisions.iter_mut().rev() {
                let Some(Decision::Search { pairwise_ahead, .. }) =
                    record.events[candidate.node].decision()
                else {
                    unreachable!("each candidate belongs to a search")
                };
                let pairs = target.observe(pairwise_ahead);
                if candidate.weight > 0. {
                    candidate.value_surprise = value_surprise(pairs, &candidate.prediction);
                }
            }
        }
        redistribute(&mut self.decisions, settings);
        for candidate in self.decisions {
            let Some(Decision::Search {
                copies, policies, ..
            }) = record.events[candidate.node].decision_mut()
            else {
                unreachable!("each candidate belongs to a search")
            };
            let weight = candidate.weight;
            let count = weight.floor() as u32 + u32::from(rng.fraction() < weight.fract());
            *copies = count;
            if count > 0 {
                *policies = candidate.policies;
            }
        }
    }
}

fn value_surprise(target: &[f64], prediction: &[f32]) -> f64 {
    debug_assert_eq!(target.len(), prediction.len());
    let pairs = target.len() / 3;
    if pairs == 0 {
        return 0.;
    }
    let kl: f64 = target
        .iter()
        .zip(prediction)
        .map(|(&t, &p)| kl_term(t, p))
        .sum();
    (kl / pairs as f64).clamp(0., 1.)
}

/// Redistribute a game's expected samples before resolving integer counts.
/// The policy term can rescue an unusually surprising zero-weight search.
fn redistribute(turns: &mut [Candidate], settings: Sampling) {
    if !settings.redistributes() {
        return;
    }
    let total: f64 = turns.iter().map(|w| w.weight).sum();
    if total < 1. {
        return;
    }
    let policy_average = turns
        .iter()
        .map(|w| w.weight * w.policy_surprise)
        .sum::<f64>()
        / total;
    let value_total: f64 = turns.iter().map(|w| w.weight * w.value_surprise).sum();
    let policy_share = settings.policy_surprise_data_weight;
    // Fade out the value term when even the most useful rows carry little signal.
    let value_share = settings.value_surprise_data_weight * (value_total / total / 0.010).min(1.);
    let policy_mass = |w: &Candidate| {
        let excess = (w.policy_surprise - 1.5 * policy_average).max(0.);
        w.weight * w.policy_surprise + (1. - w.weight) * excess
    };
    let policy_total = turns.iter().map(policy_mass).sum::<f64>();
    for w in turns {
        w.weight = (1. - policy_share - value_share) * w.weight
            + policy_share * policy_mass(w) * total / policy_total.max(1e-10)
            + value_share * w.weight * w.value_surprise * total / value_total.max(1e-10);
    }
}

#[test]
fn saved_counts_follow_rounding_and_surprise_limits() {
    let mut settings = Sampling::new(100);
    let mut budget = CopyBudget::new(3);
    assert!(settings.check_copies(0., 4, &mut budget).is_err());
    settings.check_copies(0., 3, &mut budget).unwrap();
    settings.check_copies(1., 3, &mut budget).unwrap();
    assert!(settings.check_copies(1., 1, &mut budget).is_err());

    let mut budget = CopyBudget::new(3);
    settings.policy_surprise_data_weight = 0.;
    assert!(settings.check_copies(0., 1, &mut budget).is_err());
    settings.value_surprise_data_weight = 0.;
    assert!(settings.check_copies(1., 0, &mut budget).is_err());
    assert!(settings.check_copies(1., 2, &mut budget).is_err());
    settings.check_copies(0.5, 0, &mut budget).unwrap();
    settings.check_copies(0.5, 1, &mut budget).unwrap();
}

#[test]
fn surprise_rescues_cheap_searches_and_tapers_small_value_signals() {
    let turn = |weight, policy_surprise, value_surprise| Candidate {
        node: 0,
        policies: vec![],
        prediction: vec![],
        weight,
        policy_surprise,
        value_surprise,
    };
    let mut weights = [turn(1., 0.1, 0.), turn(1., 0.1, 0.), turn(0., 0.35, 1.)];
    redistribute(&mut weights, Sampling::new(100));
    for (w, expected) in weights.iter().zip([0.75, 0.75, 0.5]) {
        assert!((w.weight - expected).abs() < 1e-12);
    }
    // Mean value KL of 0.005 gives half of the configured 10% share.
    let mut weights = [turn(1., 0.1, 0.01), turn(1., 0.1, 0.)];
    redistribute(&mut weights, Sampling::new(100));
    assert!((weights[0].weight - 1.05).abs() < 1e-12);
    assert!((weights[1].weight - 0.95).abs() < 1e-12);
    let target = [1., 0., 0., 0., 1., 0.];
    let kl = value_surprise(&target, &[0.5, 0., 0.5, 0., 1., 0.]);
    assert!((kl - 0.5 * 2f64.ln()).abs() < 1e-12);
    assert_eq!(value_surprise(&target[..3], &[0., 1., 0.]), 1.);
}
