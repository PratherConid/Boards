//! The window depends on all rows produced so far, independently of eviction.
use super::{super::settings::Training, Game, Partition, Result};
use crate::ai::runner::{lineup::UNIFORM, record::Teacher};
use serde::{Deserialize, Serialize};

#[derive(Default, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Totals {
    pub training: usize,
    pub uniform: usize,
    pub validation: usize,
}

impl Totals {
    pub fn add(&mut self, games: &[Game]) -> usize {
        let before = self.training;
        for game in games {
            match game.partition {
                Some(Partition::Train) => {
                    self.training += game.retained.rows;
                    if matches!(game.teachers.as_slice(),
                        [Teacher::Mcts { evaluator, .. }] if evaluator == UNIFORM)
                    {
                        self.uniform += game.retained.rows;
                    }
                }
                Some(Partition::Valid) => self.validation += game.retained.rows,
                _ => (),
            }
        }
        self.training - before
    }

    /// Goes' desired_window_rows. Excess uniform play earns initial training
    /// credit, but only network-guided rows can grow the window past minRows.
    pub fn window_rows(self, cfg: &Training) -> Result<usize> {
        let min = cfg.min_rows;
        let usable = self.training - self.uniform + self.uniform.min(min);
        if usable < min {
            return Ok(0);
        }
        if usable == min || cfg.expand_window_per_row == 0. {
            return Ok(min);
        }
        let scale = cfg.taper_window_scale;
        let exponent = cfg.taper_window_exponent;
        let x = (usable - min) as f64 + scale;
        let scaled =
            (x.powf(exponent) - scale.powf(exponent)) / (exponent * scale.powf(exponent - 1.));
        let rows = scaled * cfg.expand_window_per_row + min as f64;
        if !rows.is_finite() || rows >= usize::MAX as f64 {
            return Err("Replay window size overflow. Check the taper and growth settings.".into());
        }
        Ok(min.max(rows as usize))
    }
}

#[test]
fn replay_growth_uses_cumulative_network_rows() -> Result<()> {
    use super::super::settings::Settings;
    let data = serde_json::from_str(include_str!("../../../../../training/go-run.json"))?;
    let mut cfg = Settings::from_config(data)?.training;
    let window = |uniform, network| {
        Totals {
            training: uniform + network,
            uniform,
            validation: 10_000,
        }
        .window_rows(&cfg)
    };
    assert_eq!(window(2047, 0)?, 0);
    assert_eq!(window(2048, 0)?, 2048);
    assert_eq!(window(20_000, 0)?, 2048);
    // Goes' default taper, including a warm start with no uniform examples.
    for (network, expected) in [(10_000, 5919), (100_000, 34120), (1_000_000, 193896)] {
        assert_eq!(window(20_000, network)?, expected);
        assert_eq!(window(0, network + 2048)?, expected);
    }
    cfg.expand_window_per_row = 0.;
    let rows = Totals {
        training: 100_000,
        ..Default::default()
    };
    assert_eq!(rows.window_rows(&cfg)?, 2048);
    Ok(())
}
