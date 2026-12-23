//! Distributions for a fresh Go game. Each declared field replaces its
//! counterpart in the source recipe for the entire game.
use super::{
    config::{valid_komi, Config, Ko},
    ModelMatcher,
};
use crate::{
    ai::{
        generation::{Choice, Number},
        matching,
    },
    game::Sampler,
    Result,
};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ConfigGenerator {
    komi: Option<Vec<Number>>,
    ko_rule: Option<Choice<Ko>>,
}

impl ConfigGenerator {
    pub fn read(config: &Value, value: Value) -> Result<Self> {
        let g: Self = serde_json::from_value(value).map_err(|e| e.to_string())?;
        if g.komi.is_none() && g.ko_rule.is_none() {
            return Err("Specify komi or koRule.".into());
        }
        let rules = Config::rules(config["rules"].clone(), None)?;
        if let Some(komi) = &g.komi {
            if komi.len() != rules.seat_count || !komi.iter().all(|k| k.within(valid_komi)) {
                return Err("Supply one nonnegative komi distribution per seat.".into());
            }
        }
        Ok(g)
    }

    pub fn draw(&self, config: &mut Value, stream: impl Fn(&str, usize) -> Sampler) {
        let rules = &mut config["rules"];
        if let Some(komi) = &self.komi {
            let values: Vec<_> = komi
                .iter()
                .enumerate()
                .map(|(seat, k)| k.draw(stream("komi", seat)))
                .collect();
            rules["komi"] = json!(values);
        }
        if let Some(ko) = &self.ko_rule {
            rules["koRule"] = json!(ko.draw(stream("koRule", 0)));
        }
    }

    /// Check each generated domain in full. Only predicates for inherited
    /// fields should then be applied to the unmodified recipe.
    pub fn matcher_for_recipe(&self, matcher: &ModelMatcher) -> Result<ModelMatcher> {
        let mut rest = matcher.clone();
        if let Some(komi) = &self.komi {
            if komi.len() != matcher.komi.len() {
                return Err("Komi seat count differs from gameConfigMatcher.".into());
            }
            for (seat, (k, m)) in komi.iter().zip(&mut rest.komi).enumerate() {
                if !k.covered_by(m) {
                    return Err(format!(
                        "Generated komi[{seat}] is outside gameConfigMatcher."
                    ));
                }
                *m = matching::Number::Any {};
            }
        }
        if let Some(ko) = &self.ko_rule {
            if !ko.all(|v| matcher.ko_rule.matches(v)) {
                return Err("Generated koRule is outside gameConfigMatcher.".into());
            }
            rest.ko_rule = matching::Choice::Any {};
        }
        Ok(rest)
    }
}
