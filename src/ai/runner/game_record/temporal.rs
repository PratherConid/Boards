//! Fold the complete sequence of search estimates backward from the result.
//! The number of training copies never changes the time between searches.
use crate::ai::{targets::AuxiliaryHeads, Estimate};

pub struct Horizon {
    now: f64,
    future: Vec<f64>,
}

impl Horizon {
    pub fn new<T: Copy + Into<f64>>(sites: usize, coefficient: f64, terminal: &[T]) -> Self {
        Self {
            now: 1. / (1. + sites as f64 * coefficient),
            future: terminal.iter().copied().map(Into::into).collect(),
        }
    }

    pub fn observe(&mut self, values: &[f32]) -> &[f64] {
        debug_assert_eq!(self.future.len(), values.len());
        for (target, &value) in self.future.iter_mut().zip(values) {
            let value = f64::from(value);
            *target = if self.now == 1. {
                value
            } else {
                *target + self.now * (value - *target)
            };
        }
        &self.future
    }
}

pub struct Targets {
    pub outcomes: Box<[f32]>,
    /// Empty when no horizon has a complete score target.
    pub scores: Box<[f32]>,
    pub score_valid: [bool; 3],
    pub variance_time: Box<[f32]>,
}

struct Variance {
    next: f64,
    sum: f64,
    time: f64,
}

fn advantage(p: &[f32; 3]) -> f64 {
    f64::from(p[0]) - f64::from(p[2])
}

pub(super) struct Timeline {
    outcomes: Vec<Horizon>,
    scores: Vec<Horizon>,
    score_valid: [bool; 3],
    variance: Vec<Variance>,
}

impl Timeline {
    pub fn new(sites: usize, terminal: &Estimate, heads: &AuxiliaryHeads) -> Self {
        let pairs = &terminal.pairwise_ahead;
        let scores = terminal.scores.as_deref().filter(|_| heads.temporal_score);
        Self {
            outcomes: heads
                .horizons
                .into_iter()
                .map(|k| Horizon::new(sites, k, pairs))
                .collect(),
            score_valid: [scores.is_some(); 3],
            scores: if let Some(points) = scores {
                heads
                    .horizons
                    .into_iter()
                    .map(|k| Horizon::new(sites, k, points))
                    .collect()
            } else {
                vec![]
            },
            variance: if heads.variance_time {
                pairs
                    .as_chunks::<3>()
                    .0
                    .iter()
                    .map(|p| Variance {
                        next: advantage(p),
                        sum: 0.,
                        time: 0.,
                    })
                    .collect()
            } else {
                vec![]
            },
        }
    }

    pub fn observe(&mut self, pairs: &[f32], scores: Option<&[f32]>) {
        for h in &mut self.outcomes {
            h.observe(pairs);
        }
        // A missing forecast masks this and earlier searches, except that
        // a zero-coefficient horizon only needs the current search.
        for (h, valid) in self.scores.iter_mut().zip(&mut self.score_valid) {
            if let Some(points) = scores {
                *valid |= h.now == 1.;
                if *valid {
                    h.observe(points);
                }
            } else if *valid {
                *valid = false;
                h.future.fill(0.);
            }
        }
        for (v, p) in self.variance.iter_mut().zip(pairs.as_chunks::<3>().0) {
            let current = advantage(p);
            // In reverse, every future squared change is one step farther
            // away. This gives sum_k (k+1) * (value[t+k+1]-value[t+k])^2.
            v.sum += (v.next - current).powi(2);
            v.time += v.sum;
            v.next = current;
        }
    }

    pub fn targets(&self) -> Targets {
        let flatten = |hs: &[Horizon]| {
            hs.iter()
                .flat_map(|h| &h.future)
                .map(|&v| v as f32)
                .collect()
        };
        Targets {
            outcomes: flatten(&self.outcomes),
            scores: if self.score_valid.contains(&true) {
                flatten(&self.scores)
            } else {
                Box::default()
            },
            score_valid: self.score_valid,
            variance_time: self.variance.iter().map(|v| v.time as f32).collect(),
        }
    }
}

#[cfg(test)]
#[test]
fn direct_score_targets_need_only_this_search_and_a_scored_end() {
    let heads = AuxiliaryHeads {
        horizons: [0.2, 0.1, 0.],
        temporal_score: true,
        ..Default::default()
    };
    let final_points = Estimate::default().with_scores(Some(vec![10., 7.5]));
    let mut timeline = Timeline::new(9, &final_points, &heads);
    timeline.observe(&[], Some(&[4., 12.]));
    assert_eq!(timeline.targets().score_valid, [true; 3]);
    timeline.observe(&[], None);
    assert!(timeline.targets().scores.is_empty());
    timeline.observe(&[], Some(&[6., 9.]));
    let targets = timeline.targets();
    assert_eq!(targets.score_valid, [false, false, true]);
    assert_eq!(&targets.scores[4..], &[6., 9.]);

    let mut unscored = Timeline::new(9, &Estimate::default(), &heads);
    unscored.observe(&[], Some(&[6., 9.]));
    assert!(unscored.targets().scores.is_empty());
}
