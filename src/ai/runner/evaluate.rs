//! Each reversed pair is one statistical observation. A pair can only
//! contribute evidence if both games and both players had decisions.
use super::record::{MoveTrace, Record};
use crate::{event::RuleEvent, Result};
use average::{Estimate, Variance};
use serde::Serialize;
use std::{
    collections::BTreeMap,
    fs::File,
    io::{BufRead, BufReader},
    path::Path,
};

struct Game {
    source: usize,
    candidate: usize,
    point: f64,
    decisions: [usize; 2],
}

impl Game {
    fn read(r: Record) -> Result<(Self, Vec<u8>)> {
        if !r.plan.paired()
            || !matches!(r.seat_players.as_slice(), [0, 1] | [1, 0])
            || r.teachers.len() != 2
            || r.samples() != 0
        {
            return Err("Expected two match players with one seat each.".into());
        }
        let mut decisions = [0, 0];
        let mut opening = r.events.len();
        for (i, event) in r.events.iter().enumerate() {
            let count = match &event.trace {
                Some(MoveTrace::Mcts { roots }) => roots.len(),
                Some(MoveTrace::Sample | MoveTrace::External { .. }) => 1,
                _ => continue,
            };
            let RuleEvent::Move { actor, .. } = event.rule else {
                return Err("Missing decision actor.".into());
            };
            // The shared opening ends when the player takes over, even
            // if all selections in that first move are forced.
            opening = opening.min(i);
            let seat = actor.checked(2).ok_or("Invalid match actor.")?;
            decisions[r.seat_players[seat]] += count;
        }
        let candidate = r.seat_players[0]; // For a two-seat permutation the inverse equals itself.
        let point = match r.winning_player()? {
            Some(0) => 1.,
            Some(_) => 0.,
            None => 0.5,
        };
        let context = serde_json::to_vec(&(
            r.run,
            r.seed,
            r.split,
            r.plan,
            r.utility,
            &r.origin,
            r.config,
            &r.events[..opening],
            r.teachers,
        ))
        .map_err(|e| e.to_string())?;
        Ok((
            Self {
                source: r.origin.source,
                candidate,
                point,
                decisions,
            },
            context,
        ))
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub scheduled_pairs: usize,
    pub pairs: usize,
    pub excluded_pairs: usize,
    automatic_games: usize,
    decisions: [usize; 2],
    wins: usize,
    losses: usize,
    draws: usize,
    pub score: Option<f64>,
    #[serde(rename = "pairedSE")]
    pub paired_se: Option<f64>,
    by_seat: [Option<f64>; 2],
}

#[derive(Default)]
struct Totals {
    scheduled: usize,
    automatic: usize,
    decisions: [usize; 2],
    wins: usize,
    losses: usize,
    points: [f64; 2],
    observations: Variance,
}

impl Totals {
    fn add(&mut self, first: &Game, second: &Game) {
        self.scheduled += 1;
        let counts = [0, 1].map(|i| first.decisions[i] + second.decisions[i]);
        for (total, count) in self.decisions.iter_mut().zip(counts) {
            *total += count;
        }
        let empty = [first, second]
            .iter()
            .filter(|g| g.decisions == [0, 0])
            .count();
        self.automatic += empty;
        if empty > 0 || counts.contains(&0) {
            return;
        }
        for g in [first, second] {
            self.points[g.candidate] += g.point;
            self.wins += usize::from(g.point == 1.);
            self.losses += usize::from(g.point == 0.);
        }
        self.observations.add((first.point + second.point) / 2.);
    }

    fn summary(self) -> Summary {
        let pairs = self.observations.len() as usize;
        let n = pairs as f64;
        let mean = |sum| (pairs > 0).then(|| sum / n);
        let score = mean(self.points.iter().sum::<f64>() / 2.);
        let paired_se = (pairs > 1).then(|| self.observations.error());
        Summary {
            scheduled_pairs: self.scheduled,
            pairs,
            excluded_pairs: self.scheduled - pairs,
            automatic_games: self.automatic,
            decisions: self.decisions,
            wins: self.wins,
            losses: self.losses,
            draws: 2 * pairs - self.wins - self.losses,
            score,
            paired_se,
            by_seat: self.points.map(mean),
        }
    }
}

#[derive(Serialize)]
pub struct Report {
    pub sources: BTreeMap<usize, Summary>,
    pub overall: Overall,
}

#[derive(Serialize)]
pub struct Overall {
    #[serde(flatten)]
    pub scores: Summary,
    #[serde(rename = "fixedMixSE")]
    fixed_mix_se: Option<f64>,
}

pub fn report(path: &Path) -> Result<Report> {
    let mut games = BTreeMap::new();
    // Drop the full setup as soon as both halves arrive. Aggregate scores in index order.
    let mut openings = BTreeMap::new();
    let stream = File::open(path).map_err(|e| format!("Cannot read {}: {e}", path.display()))?;
    for line in BufReader::new(stream).lines() {
        let record: Record =
            serde_json::from_str(&line.map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
        let i = record.index;
        let (game, opening) = Game::read(record)?;
        if games.insert(i, game).is_some() {
            return Err("Expected unique match indices.".into());
        }
        if let Some(other) = openings.remove(&(i ^ 1)) {
            if opening != other {
                return Err(format!("Pair {} changed setup, opening or teacher.", i / 2));
            }
        } else {
            openings.insert(i, opening);
        }
    }
    if games.is_empty() || !games.len().is_multiple_of(2) {
        return Err("Expected complete game pairs.".into());
    }
    let mut groups = BTreeMap::<usize, Totals>::new();
    let mut all = Totals::default();
    while let Some((i, a)) = games.pop_first() {
        let b = games
            .remove(&(i ^ 1))
            .ok_or_else(|| format!("Missing partner for match {i}."))?;
        if a.candidate == b.candidate {
            return Err(format!("Pair {} did not reverse seats.", i / 2));
        }
        groups.entry(a.source).or_default().add(&a, &b);
        all.add(&a, &b);
    }
    let sources: BTreeMap<_, _> = groups
        .into_iter()
        .map(|(i, totals)| (i, totals.summary()))
        .collect();
    let scores = all.summary();
    let fixed_mix_se = if scores.excluded_pairs == 0 {
        sources.values().try_fold(0f64, |se, s| {
            Some(se.hypot(s.paired_se? * s.pairs as f64 / scores.pairs as f64))
        })
    } else {
        None
    };
    Ok(Report {
        sources,
        overall: Overall {
            scores,
            fixed_mix_se,
        },
    })
}
