//! Check every declared branch without generating games or visiting the
//! Cartesian product of unrelated rules.
use super::{GeneratedVec, Generator, Ids, Limit, Result, RuleGenerator, Rules, Value};
use crate::go::{
    config::{check_colors, valid_komi, MAX_LIMIT},
    neural::Shape,
};

impl RuleGenerator {
    pub(super) fn read(mut value: Value) -> Result<Self> {
        // Indexed defaults need a color count even when the palette itself
        // is a choice. Every alternative is checked against this count below.
        let stones = GeneratedVec::<Generator<String>>::read(value["stones"].clone())?;
        Rules::defaults(&mut value, stones.alternatives()[0].len(), None)?;
        serde_json::from_value(value).map_err(|e| e.to_string())
    }
}

fn length<T>(row: &[T], count: usize, name: &str) -> Result<()> {
    if row.len() != count {
        return Err(format!(
            "Expected {count} entries for {name} in every alternative."
        ));
    }
    Ok(())
}

fn ids(input: &Ids, min: u64, max: u64, name: &str) -> Result<()> {
    if input
        .alternatives()
        .iter()
        .flatten()
        .any(|x| !x.within(|v| min <= v && v <= max))
    {
        return Err(format!("Invalid {name}."));
    }
    Ok(())
}

fn limit(x: &Limit) -> Result<()> {
    if !x.within(|v| v.is_none_or(|n| n <= MAX_LIMIT)) {
        return Err("Placement and ply limits must be nonnegative safe integers or null.".into());
    }
    Ok(())
}

pub(super) fn shape(rules: &Generator<RuleGenerator>, vertices: Option<usize>) -> Result<Shape> {
    let first = &rules.alternatives()[0];
    let mut shape = Shape {
        seats: first.seat_count,
        colors: first.stones.alternatives()[0].len(),
        turns: first.turns.alternatives()[0].len(),
        selection: false,
    };
    if shape.turns == 0 {
        return Err("Set up at least one turn.".into());
    }
    for r in rules.alternatives() {
        r.validate(&mut shape, vertices)?;
    }
    Ok(shape)
}

impl RuleGenerator {
    fn validate(&self, shape: &mut Shape, vertices: Option<usize>) -> Result<()> {
        let Shape {
            seats,
            colors,
            turns,
            ..
        } = *shape;
        if self.seat_count != seats {
            return Err("All Go rule alternatives need the same seatCount.".into());
        }
        for row in self.stones.alternatives() {
            length(row, colors, "stones")?;
            for cell in row {
                check_colors(cell.alternatives())?;
            }
        }
        for schedule in self.turns.alternatives() {
            length(schedule, turns, "turns")?;
            for turn in schedule.iter().flat_map(Generator::alternatives) {
                if turn.player.bounds().1 >= seats as u64 {
                    return Err("Invalid turn seat.".into());
                }
                ids(&turn.stones, 1, colors as u64, "offered stones")?;
                ids(&turn.protected, 1, colors as u64, "protected stones")?;
                ids(&turn.friendly, 1, colors as u64, "friendly stones")?;
                shape.selection |= turn.stones.alternatives().iter().any(|row| {
                    if row.len() < 2 {
                        return false;
                    }
                    // Repeated offers of one fixed ID collapse to one choice.
                    let first = row[0].bounds().0;
                    row.iter().any(|id| id.bounds() != (first, first))
                });
            }
        }
        for colors_scoring in self.scoring.alternatives() {
            length(colors_scoring, colors, "scoring")?;
            for weights in colors_scoring.iter().flat_map(Generator::alternatives) {
                weights.validate(seats)?;
            }
        }
        for matrix in self.player_limits.alternatives() {
            length(matrix, colors, "playerLimits")?;
            for row in matrix.iter().flat_map(Generator::alternatives) {
                length(row, seats, "playerLimits row")?;
                row.iter().try_for_each(limit)?;
            }
        }
        for row in self.global_limits.alternatives() {
            length(row, colors, "globalLimits")?;
            row.iter().try_for_each(limit)?;
        }
        for bounds in self.move_bounds.alternatives() {
            limit(&bounds.max_plies)?;
            if let Some(factor) = &bounds.ply_bound_by_num_node {
                if !factor.within(|k| k.is_finite() && k >= 0.) {
                    return Err("plyBoundByNumNode must be finite and nonnegative.".into());
                }
            }
        }
        for row in self.komi.alternatives() {
            length(row, seats, "komi")?;
            if row.iter().any(|k| !k.within(valid_komi)) {
                return Err("Each seat needs a nonnegative komi.".into());
            }
        }
        if let Some(n) = vertices {
            for cells in self.setup.alternatives().iter().filter(|s| !s.is_empty()) {
                length(cells, n, "setup")?;
            }
        }
        ids(&self.setup, 0, colors as u64, "setup color")
    }
}
