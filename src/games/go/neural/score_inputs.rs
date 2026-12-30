//! Global channels selected by the model. A null branch contributes no
//! channels. The game supplies coefficients once and counts every position.
use super::{checked, Counts, Descriptor, Result};
use crate::go::scoring::Scoring;
use serde::Deserialize;

pub(super) type MatrixMask = Vec<Option<Vec<bool>>>;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct ScoringMask {
    territory: Option<Vec<bool>>,
    stones: Option<Vec<bool>>,
    captures: Option<MatrixMask>,
}

#[derive(Clone, Copy)]
enum Term {
    Territory,
    Stones,
    Captures(usize),
}

struct Coefficient {
    color: usize,
    term: Term,
    seat: usize,
}

impl Coefficient {
    fn present(&self, c: Counts) -> bool {
        self.color < c.colors
            && self.seat < c.seats
            && !matches!(self.term, Term::Captures(actor) if actor >= c.seats)
    }

    fn name(&self) -> String {
        let color = self.color + 1;
        let seat = self.seat;
        match self.term {
            Term::Territory => format!("scoring.{color}.territory.{seat}"),
            Term::Stones => format!("scoring.{color}.stones.{seat}"),
            Term::Captures(actor) => format!("scoring.{color}.captures.{actor}.{seat}"),
        }
    }

    fn value(&self, scoring: &[Scoring]) -> Result<f32> {
        let weights = &scoring[self.color];
        let row = match self.term {
            Term::Territory => &weights.territory,
            Term::Stones => &weights.stones,
            Term::Captures(actor) => &weights.captures[actor],
        };
        let value = row[self.seat] as f32;
        if !value.is_finite() {
            return Err(format!("{} exceeds the neural input range.", self.name()));
        }
        Ok(value)
    }
}

pub(super) struct ScoreInputs {
    weights: Vec<Coefficient>,
    captures: Vec<(usize, usize)>,
    n_bound: f32,
}

impl ScoreInputs {
    pub fn new(c: Counts, input: &Descriptor, names: &mut Vec<String>) -> Result<Self> {
        let mut weights = vec![];
        let colors = checked(&input.scoring, c.colors, "scoring")?;
        for (color, mask) in colors.iter().enumerate() {
            let Some(mask) = mask else { continue };
            let mut add = |term, row: &Option<Vec<bool>>, field: &str| -> Result<()> {
                let row = checked(row, c.seats, format_args!("scoring[{color}].{field}"))?;
                for (seat, &enabled) in row.iter().enumerate() {
                    if enabled {
                        weights.push(Coefficient { color, term, seat });
                    }
                }
                Ok(())
            };
            add(Term::Territory, &mask.territory, "territory")?;
            add(Term::Stones, &mask.stones, "stones")?;
            let rows = checked(
                &mask.captures,
                c.seats,
                format_args!("scoring[{color}].captures"),
            )?;
            for (actor, row) in rows.iter().enumerate() {
                add(Term::Captures(actor), row, &format!("captures[{actor}]"))?;
            }
        }
        names.extend(weights.iter().map(Coefficient::name));

        let mut captures = vec![];
        let rows = checked(&input.capture_counts, c.colors, "captureCounts")?;
        for (color, row) in rows.iter().enumerate() {
            let row = checked(row, c.seats, format_args!("captureCounts[{color}]"))?;
            for (actor, &enabled) in row.iter().enumerate() {
                if enabled {
                    names.push(format!("captureCounts.{}.{actor}", color + 1));
                    captures.push((color, actor));
                }
            }
        }
        Ok(Self {
            weights,
            captures,
            n_bound: input.n_bound as f32,
        })
    }

    /// A generator can select different tables, matrices, rows and leaves.
    /// Only coefficients included in the input must fit a neural float.
    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    pub fn check_source(&self, rules: &crate::go::generator::RuleGenerator) -> Result<()> {
        use crate::go::generator::{Points, ScoringGenerator};
        for weight in &self.weights {
            if !weight.present(rules.counts) {
                continue;
            }
            let fits = |points: &Points| {
                points
                    .alternatives()
                    .iter()
                    .all(|row| row[weight.seat].within(|value| (value as f32).is_finite()))
            };
            let choices = rules
                .scoring
                .alternatives()
                .iter()
                // Presets only produce coefficients in [0, 1].
                .filter_map(|scoring| match scoring {
                    ScoringGenerator::Preset { .. } => None,
                    ScoringGenerator::Custom { colors } => Some(colors.alternatives()),
                })
                .flatten()
                .flat_map(|table| table[weight.color].alternatives());
            for coefficients in choices {
                let valid = match weight.term {
                    Term::Territory => fits(&coefficients.territory),
                    Term::Stones => fits(&coefficients.stones),
                    Term::Captures(actor) => coefficients
                        .captures
                        .alternatives()
                        .iter()
                        .all(|matrix| fits(&matrix[actor])),
                };
                if !valid {
                    return Err(format!(
                        "Generated {} exceeds the neural input range.",
                        weight.name()
                    ));
                }
            }
        }
        Ok(())
    }

    pub fn bind(&mut self, rules: &crate::go::config::Rules, base: &mut Vec<f32>) -> Result<()> {
        for weight in std::mem::take(&mut self.weights) {
            base.push(if weight.present(rules.counts) {
                weight.value(&rules.scoring)?
            } else {
                0.
            });
        }
        Ok(())
    }

    pub fn encode(&self, counts: &[Vec<usize>], values: &mut Vec<f32>) {
        // The same vertex can be captured repeatedly. nBound is only a scale.
        for &(color, actor) in &self.captures {
            let count = counts
                .get(color)
                .and_then(|row| row.get(actor))
                .copied()
                .unwrap_or(0);
            values.push(count as f32 / self.n_bound);
        }
    }
}
