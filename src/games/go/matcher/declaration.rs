//! Training declarations compile to ordinary board identities and scoring
//! coefficients. Model discovery never needs the original declaration.
mod scoring;

use super::{BoardMatcher, ModelMatcher, RuleMatcher};
use crate::{ai::matching::Choice, cleg, Result};
use itertools::Itertools;
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Declaration {
    board: BoardDeclaration,
    rules: Choice<RuleMatcher<scoring::Declaration>>,
}

impl RuleMatcher<scoring::Declaration> {
    fn compile(self) -> Result<RuleMatcher> {
        self.counts.validate()?;
        Ok(RuleMatcher {
            counts: self.counts,
            scoring: scoring::compile(self.scoring, self.counts)?,
            stones: self.stones,
            turns: self.turns,
            komi: self.komi,
            player_limits: self.player_limits,
            global_limits: self.global_limits,
            ko_rule: self.ko_rule,
            forced_pass_only: self.forced_pass_only,
            allow_suicide: self.allow_suicide,
            max_plies: self.max_plies,
            setup: self.setup,
        })
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct BoardDeclaration {
    #[serde(default)]
    cleg: Vec<String>,
    cleg_list: Option<ProgramText>,
}

#[derive(Deserialize)]
#[serde(
    untagged,
    deny_unknown_fields,
    expecting = "a Cleg source string or an object with a lines array"
)]
enum ProgramText {
    Inline(String),
    Multiline { lines: Vec<String> },
}

impl BoardDeclaration {
    fn compile(self) -> Result<BoardMatcher> {
        let mut programs = self.cleg;
        BoardMatcher::normalize(&mut programs, "cleg")?;
        if let Some(program) = self.cleg_list {
            let source = match program {
                ProgramText::Inline(text) => text,
                ProgramText::Multiline { lines } => lines.join("\n"),
            };
            let mut generated = cleg::string_list(&source)
                .map_err(|e| format!("board.clegList (without a seed or fonts): {e}"))?;
            BoardMatcher::normalize(&mut generated, "clegList")?;
            programs.extend(generated);
        }
        Ok(BoardMatcher {
            cleg: programs.into_iter().unique().collect(),
        })
    }
}

impl ModelMatcher {
    pub fn compile(value: Value) -> Result<Self> {
        let Declaration { board, rules } =
            serde_json::from_value(value).map_err(|e| e.to_string())?;
        Self {
            board: board.compile()?,
            rules: match rules {
                Choice::Single(r) => Choice::Single(r.compile()?),
                Choice::OneOf { values } => Choice::OneOf {
                    values: values
                        .into_iter()
                        .map(RuleMatcher::compile)
                        .collect::<Result<_>>()?,
                },
                Choice::Any {} => {
                    return Err("Go rules must declare seatCount, colorCount and turnCount.".into())
                }
            },
        }
        .validate()
    }
}

#[cfg(test)]
mod tests {
    use crate::game_model::{GameConfigMatcher, MatcherInput};
    use serde_json::{json, Value};

    #[test]
    fn rectangle_starters_export_only_board_identities() {
        let mixed = include_str!("../../../../training/go-mixed-run.json");
        let preset =
            include_str!("../../../../public/board_presets/rect_13_13_nice_drop_0.05.cleg");
        for (config, lo, hi, nice_drop) in [
            (
                include_str!("../../../../training/go-run.json"),
                7,
                13,
                false,
            ),
            (
                include_str!("../../../../training/go-cnn-run.json"),
                7,
                13,
                false,
            ),
            (mixed, 9, 15, true),
        ] {
            let mut expected = Vec::new();
            let mut add = |rect: String, rate: &str| {
                expected.push(format!("{rect};"));
                if nice_drop {
                    let program = preset.replace("rectB(13, 13)", &rect).replace("0.05", rate);
                    expected.push(crate::cleg::program_identity(&program).unwrap());
                }
            };
            add(
                format!("rectB(randInt({lo}, {hi}), randInt({lo}, {hi}))"),
                r#"" + randReal(0, 0.1) + ""#,
            );
            for w in lo..=hi {
                for h in lo..=hi {
                    add(format!("rectB({w}, {h})"), "0.05");
                }
            }
            let raw = serde_json::from_str::<Value>(config).unwrap()["gameConfigMatcher"].take();
            assert!(GameConfigMatcher::read("go", raw.clone()).is_err());
            let saved = json!(MatcherInput::Declaration(raw).parse("go").unwrap());
            assert_eq!(saved["board"], json!({"cleg": expected}));
            GameConfigMatcher::read("go", saved).unwrap();
        }
    }

    #[test]
    fn list_evaluation_is_seedless_and_checks_generated_board_programs() {
        let compile = |source: &str| {
            let mut config: Value =
                serde_json::from_str(include_str!("../../../../training/go-run.json")).unwrap();
            config["gameConfigMatcher"]["board"] = json!({"clegList": source});
            MatcherInput::Declaration(config["gameConfigMatcher"].take()).parse("go")
        };
        let generated = compile(r#"["rectB(7,8);", "rectB(7, 8);"];"#).unwrap();
        assert_eq!(json!(generated)["board"], json!({"cleg":["rectB(7, 8);"]}));
        for (source, expected) in [
            ("nil(string);", "at least one Cleg program"),
            ("rectB(7, 8);", "string[]"),
            (r#"["rectB(7,8);", "42;"];"#, "board.clegList[1]"),
            (
                r#"["rectB(" + randInt(7, 13) + ", 8);"];"#,
                "needs a board seed",
            ),
        ] {
            let error = compile(source).err().unwrap();
            assert!(error.contains(expected), "{error}");
        }
    }
}
