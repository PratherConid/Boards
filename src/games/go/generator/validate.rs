//! Check every declared branch without generating games or visiting the
//! Cartesian product of unrelated rules.
use super::{
    ColorScoringGenerator, Counts, Generator, Ids, Limit, Points, Result, RuleGenerator, Rules,
    ScoringGenerator, Value,
};
use crate::go::config::{check_colors, valid_komi, MAX_LIMIT};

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

fn points(input: &Points, seats: usize, field: &str, valid: fn(f64) -> bool) -> Result<()> {
    for row in input.alternatives() {
        length(row, seats, field)?;
        if row.iter().any(|g| !g.within(valid)) {
            return Err(format!("Invalid generated {field} value."));
        }
    }
    Ok(())
}

impl ColorScoringGenerator {
    fn validate(&self, seats: usize) -> Result<()> {
        points(&self.territory, seats, "scoring.territory", f64::is_finite)?;
        points(&self.stones, seats, "scoring.stones", f64::is_finite)?;
        for matrix in self.captures.alternatives() {
            length(matrix, seats, "scoring.captures")?;
            for row in matrix {
                points(row, seats, "scoring.captures row", f64::is_finite)?;
            }
        }
        Ok(())
    }
}

impl RuleGenerator {
    pub(super) fn read(mut value: Value) -> Result<Self> {
        Rules::defaults(&mut value, None)?;
        let rules: Self = serde_json::from_value(value).map_err(|e| e.to_string())?;
        rules.validate()?;
        Ok(rules)
    }

    pub(in crate::go) fn needs_selection(&self) -> bool {
        self.turns
            .alternatives()
            .iter()
            .flatten()
            .flat_map(Generator::alternatives)
            .flat_map(|turn| turn.stones.alternatives())
            .any(|row| {
                // Repeated offers of one fixed ID collapse to one choice.
                row.len() > 1 && {
                    let first = row[0].bounds().0;
                    row.iter().any(|id| id.bounds() != (first, first))
                }
            })
    }

    fn validate(&self) -> Result<()> {
        let Counts {
            seats,
            colors,
            turns,
        } = self.counts;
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
            }
        }
        for scoring in self.scoring.alternatives() {
            match scoring {
                ScoringGenerator::Preset { owners, .. } => {
                    for table in owners.alternatives() {
                        length(table, colors, "scoring.owners")?;
                        for row in table.iter().flat_map(Generator::alternatives) {
                            length(row, seats, "scoring.owners row")?;
                        }
                    }
                }
                ScoringGenerator::Custom { colors: tables } => {
                    for table in tables.alternatives() {
                        length(table, colors, "scoring.colors")?;
                        for weights in table.iter().flat_map(Generator::alternatives) {
                            weights.validate(seats)?;
                        }
                    }
                }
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
        points(&self.komi, seats, "komi", valid_komi)?;
        ids(&self.setup, 0, colors as u64, "setup color")?;
        Ok(())
    }
}
