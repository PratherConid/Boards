use super::*;
const CLAIM: &str = "claim-draw";

impl Chess {
    pub fn selections(&self, m: Step, claim: bool) -> Vec<usize> {
        let n = self.info.board.len();
        let mut actions = Vec::with_capacity(4);
        if claim {
            actions.push(n + 4)
        }
        actions.push(m.from);
        actions.push(if self.random {
            m.castle.map_or(m.to, |i| self.castles[i].rook)
        } else {
            m.to
        });
        if let Some(kind) = m.promote {
            actions.push(n + PROMOTIONS.iter().position(|&k| k == kind).unwrap())
        }
        actions
    }
    pub fn choice(&self, m: Step, claim: bool) -> Choice {
        let a = self.selections(m, claim);
        let start = usize::from(claim);
        let mut label = self.label(m);
        if claim {
            label = format!("Draw claim with {label}")
        }
        let mut c = Choice::new(&a, label, [("squares", vertices(&a[start..start + 2]))]);
        let fields = &mut c.r#move.fields;
        if self.random && m.castle.is_some() {
            fields.insert(
                "castle".into(),
                option(if a[start + 1] > m.from {
                    "short"
                } else {
                    "long"
                }),
            );
        }
        if let Some(kind) = m.promote {
            fields.insert("promotion".into(), option(NAMES[kind as usize]));
        }
        if claim {
            fields.insert("command".into(), option(CLAIM));
        }
        c
    }
    pub fn choices(&self, s: &State, a: &[usize]) -> Draft {
        let command = self.info.finish() - 1;
        let mut draft = Draft::default();
        let mut seen = vec![false; self.info.finish()];
        let mut add = |action: usize| {
            if !seen[action] {
                seen[action] = true;
                draft.next.push(action)
            }
        };
        let claim = a.first() == Some(&command);
        if !claim {
            for &m in &s.moves {
                let selections = self.selections(m, false);
                if let Some(rest) = selections.strip_prefix(a) {
                    if rest.is_empty() {
                        draft.complete = Some(self.choice(m, false))
                    } else {
                        add(rest[0])
                    }
                }
            }
        }
        let immediate = s.board.half >= 100 || s.repeats() >= 3;
        if a.is_empty() && (immediate || !s.claims.is_empty()) {
            add(command)
        }
        if claim {
            if a.len() == 1 && immediate {
                draft.complete = Some(Choice::new(a, "Draw claimed", [("command", option(CLAIM))]))
            }
            for &m in &s.claims {
                let selections = self.selections(m, true);
                if let Some(rest) = selections.strip_prefix(a) {
                    if rest.is_empty() {
                        draft.complete = Some(self.choice(m, true))
                    } else {
                        add(rest[0])
                    }
                }
            }
        }
        draft
    }
}
