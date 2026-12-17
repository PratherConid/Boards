//! Rule settings can vary across a model's explicit list of configurations.
//! Build constant channels once per setup. Only counters vary during play.
use super::super::{
    config::{Ko, Scoring},
    Go, World,
};

impl Go {
    pub(super) fn rule_channels(&self, names: &mut Vec<String>) -> Vec<f32> {
        let c = &self.config;
        let mut values = vec![];
        let mut field = |key, value| {
            names.push(key);
            values.push(value);
        };
        let bit = |flag: bool| u8::from(flag) as f32;
        field("forcedPassOnly".into(), bit(c.forced_pass_only));
        field("allowSuicide".into(), bit(c.allow_suicide));
        for (name, rule) in [
            ("simple", Ko::Simple),
            ("positional", Ko::Positional),
            ("situational", Ko::Situational),
        ] {
            field(format!("ko.{name}"), bit(c.ko_rule == rule));
        }
        for (name, rule) in [
            ("area", Scoring::Area),
            ("stone", Scoring::Stone),
            ("territory", Scoring::Territory),
            ("territoryOnly", Scoring::Territoryonly),
        ] {
            field(format!("score.{name}"), bit(c.score_rule == rule));
        }
        for (s, &komi) in c.komi.iter().enumerate() {
            field(format!("logKomi.{s}"), libm::log1p(komi) as f32);
            for (i, owners) in c.stone_owners.iter().enumerate() {
                field(
                    format!("owns.{s}.{}", i + 1),
                    bit(owners.contains(&(s as u64))),
                );
            }
        }
        for (t, turn) in c.turns.iter().enumerate() {
            field(
                format!("player.{t}"),
                turn.player.value() as f32 / c.seat_count as f32,
            );
            for (kind, set) in [
                ("offered", &turn.stones),
                ("protected", &turn.protected),
                ("friendly", &turn.friendly),
            ] {
                for color in 1..=c.stones.len() as u64 {
                    field(format!("{kind}.{t}.{color}"), bit(set.contains(&color)));
                }
            }
        }
        self.finite_limits(|counter, limit| {
            field(
                format!("logLimit.{}", counter.label()),
                libm::log1p(limit as f64) as f32,
            );
        });
        values
    }

    pub(super) fn budget_names(&self, global: &mut Vec<String>) {
        self.finite_limits(|counter, limit| {
            let name = counter.label();
            global.push(name.clone());
            global.extend((0..limbs(limit)).map(|k| format!("{name}.part{k}")));
        });
    }

    pub(super) fn budget_values(&self, context: &mut Vec<f32>, w: &World, ply: usize) {
        self.finite_limits(|counter, limit| {
            let left = limit.saturating_sub(counter.used(w, ply));
            context.push(left as f32 / limit.max(1) as f32);
            for k in 0..limbs(limit) {
                context.push(((left >> (18 * k)) & 0x3ffff) as f32 / 262144.);
            }
        });
    }

    fn finite_limits(&self, mut visit: impl FnMut(Counter, u64)) {
        let config = &self.config;
        if let Some(limit) = config.max_plies {
            visit(Counter::Plies, limit);
        }
        for (i, &limit) in config.global_limits.iter().enumerate() {
            if let Some(n) = limit {
                visit(Counter::Total(i), n);
            }
            for (s, &per_seat) in config.player_limits[i].iter().enumerate() {
                if let Some(n) = per_seat {
                    visit(Counter::Seat(i, s), n);
                }
            }
        }
    }
}

enum Counter {
    Plies,
    Total(usize),
    Seat(usize, usize),
}

impl Counter {
    fn label(&self) -> String {
        match self {
            Self::Plies => "pliesRemaining".into(),
            Self::Total(i) => format!("remaining.{}", i + 1),
            Self::Seat(i, s) => format!("remaining.{}.{s}", i + 1),
        }
    }

    fn used(&self, w: &World, ply: usize) -> u64 {
        match *self {
            Self::Plies => ply as u64,
            Self::Total(i) => w.totals[i],
            Self::Seat(i, s) => w.placements[i][s],
        }
    }
}

// A normalized fraction can lose the last unit of a large limit. Also
// supply exactly representable 18-bit limbs when that can happen.
fn limbs(limit: u64) -> u32 {
    if limit < 1 << 24 {
        0
    } else {
        (u64::BITS - limit.leading_zeros()).div_ceil(18)
    }
}
