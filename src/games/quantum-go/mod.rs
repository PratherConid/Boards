mod measurement;
use crate::{
    game::*,
    go::{Go, World},
    moves::*,
    Result,
};
use measurement::{Measurement, Observation};
use serde_json::{json, Value};

pub struct Quantum {
    go: Go,
    limit: usize,
}
#[derive(Clone)]
pub struct State {
    worlds: Vec<World>,
    used: Vec<(usize, Vec<usize>)>,
    passes: Vec<bool>,
    pending: Option<Measurement>,
    observed: Option<Observation>,
}

impl Quantum {
    pub fn new(mut config: Value) -> Result<Self> {
        let limit = config["maxWorlds"].as_u64().unwrap_or(0);
        let size = config["size"].as_u64().unwrap_or(0);
        if !(1..=512).contains(&limit) || !(3..=19).contains(&size) {
            return Err(
                "Quantum Go supports boards from 3×3 to 19×19 and a limit of 1–512 realities."
                    .into(),
            );
        }
        let mut rules = config["rules"].take();
        if !rules.is_object() {
            return Err("Quantum Go needs a board.".into());
        }
        rules["scoreRule"] = json!("stone");
        rules["komi"] = json!([0, 4]);
        let mut go = Go::new(rules)?;
        if go.info.seats.len() != 2
            || go.info.palette.len() != 2
            || go.info.board.len() != (size * size) as usize
        {
            return Err("Invalid Quantum Go board or colors.".into());
        }
        go.info.id = "quantum-go";
        go.info.title = "Quantum Go".into();
        go.info.palette.clear();
        go.info.extra = json!({});
        go.info.features = Features {
            chance: true,
            transition: true,
            ..Features::default()
        };
        Ok(Self {
            go,
            limit: limit as usize,
        })
    }
    fn roles(&self, s: &State) -> Vec<[usize; 2]> {
        let mut counts = vec![[0, 0]; self.go.info.board.len()];
        for world in &s.worlds {
            for (i, &stone) in world.cells().iter().enumerate() {
                if stone != 0 {
                    counts[i][stone - 1] += 1
                }
            }
        }
        counts
    }
    fn pass(&self, p: &Position<State>, intentional: bool) -> Position<State> {
        let mut s = p.state.clone();
        s.observed = None;
        s.passes.push(intentional);
        s.worlds = p
            .state
            .worlds
            .iter()
            .map(|w| self.go.pass(w, p.ply, false))
            .collect();
        let mut next = Position::new(s, 1 - p.actor, p.ply + 1);
        let s = &mut next.state;
        if s.passes.len() >= 5 {
            if s.worlds.len() == 1 {
                self.count(&mut next)
            } else {
                s.pending = Some(Measurement::End)
            }
        } else if s.passes.len() >= 2
            && s.passes.iter().rev().take(2).any(|&v| v)
            && s.worlds.len() > 1
        {
            s.pending = Some(Measurement::Pass)
        }
        next
    }
    fn count(&self, p: &mut Position<State>) {
        let (scores, _) = self.go.score(&p.state.worlds[0]);
        let winners = (0..2).filter(|&i| scores[i] > scores[1 - i]).collect();
        p.result = Some(Outcome::new("passes", winners, "Five consecutive passes"));
    }
}

impl Game for Quantum {
    type State = State;
    fn info(&self) -> &Info {
        &self.go.info
    }
    fn initial(&self) -> Position<State> {
        Position::new(
            State {
                worlds: vec![self.go.start()],
                used: vec![],
                passes: vec![],
                pending: None,
                observed: None,
            },
            0,
            0,
        )
    }
    fn fields(&self) -> &[&str] {
        &["sites"]
    }
    fn after_rollback(&self, retained: &[Position<State>]) {
        self.go
            .retain_worlds(retained.iter().flat_map(|p| &p.state.worlds))
    }
    fn draft(&self, p: &Position<State>, a: &[usize]) -> Draft {
        let s = &p.state;
        if s.pending.is_some() || a.len() > 3 {
            return Draft::default();
        }
        let eligible: Vec<_> = self
            .roles(s)
            .into_iter()
            .map(|[b, w]| b + w < s.worlds.len())
            .collect();
        if a.iter()
            .enumerate()
            .any(|(i, &id)| !eligible[id] || a[..i].contains(&id))
        {
            return Draft::default();
        }
        let used: Vec<_> = s
            .used
            .iter()
            .filter(|(actor, sites)| {
                *actor == p.actor
                    && sites.iter().all(|&i| eligible[i])
                    && a.iter().all(|i| sites.contains(i))
            })
            .map(|(_, sites)| sites)
            .collect();
        let mut draft = Draft::default();
        if a.is_empty() {
            draft.complete = Some(Choice::pass())
        } else if a.len() >= 2 && !used.iter().any(|sites| sites.len() == a.len()) {
            let mut sites = a.to_vec();
            sites.sort_unstable();
            let label = sites
                .iter()
                .map(|&i| self.info().board.name(i))
                .collect::<Vec<_>>()
                .join(" / ");
            draft.complete = Some(Choice::new(&sites, label, [("sites", vertices(&sites))]))
        }
        if a.len() < 3 {
            let count = eligible.iter().filter(|&&ok| ok).count();
            draft.next = (0..eligible.len())
                .filter(|i| {
                    if !eligible[*i] || a.contains(i) {
                        return false;
                    }
                    let left = count - a.len() - 1;
                    (2usize..=3).any(|size| {
                        let combinations = match size.checked_sub(a.len() + 1) {
                            Some(0) => 1,
                            Some(1) => left,
                            Some(2) => left * left.saturating_sub(1) / 2,
                            _ => 0,
                        };
                        combinations
                            > used
                                .iter()
                                .filter(|sites| sites.len() == size && sites.contains(i))
                                .count()
                    })
                })
                .collect();
        }
        draft
    }
    fn actor(&self, p: &Position<State>) -> Option<usize> {
        (p.result.is_none() && p.state.pending.is_none()).then_some(p.actor)
    }
    fn view(&self, p: &Position<State>) -> Value {
        let s = &p.state;
        let total = s.worlds.len();
        let pieces=self.roles(s).into_iter().map(|[b,w]|{
            if b+w==0{Value::Null}
            else if b==total||w==total{json!({"kind":"stone","color":usize::from(w==total)})}
            else{json!({"kind":"quantum","color":usize::from(w>b),"proportions":[b as f64/total as f64,w as f64/total as f64]})}
        }).collect();
        let mut v = p.view(pieces);
        if s.pending.is_some() {
            v["actor"] = Value::Null;
            v["notice"] = json!("Resolving measurement")
        } else {
            v["notice"] = json!(format!(
                "{total} {}",
                if total == 1 { "reality" } else { "realities" }
            ))
        }
        if let Some(o) = &s.observed {
            o.report(&mut v, &self.info().board)
        }
        if p.result.is_some() && s.passes.len() >= 5 {
            v["scores"] = json!(self.go.score(&s.worlds[0]).0)
        }
        v
    }
    fn play(&self, p: &Position<State>, choice: &Choice) -> Result<Position<State>> {
        let sites = &choice.selections;
        if sites.is_empty() {
            return Ok(self.pass(p, true));
        }
        let mut possible = vec![false; self.info().board.len()];
        let mut placements = vec![];
        for world in &p.state.worlds {
            for m in self.go.placements(world, p.ply, sites.iter().copied()) {
                possible[m.site()] = true;
                placements.push((world, m));
            }
        }
        if sites.iter().any(|&i| !possible[i]) {
            return Ok(self.pass(p, false));
        }
        // An impossible selection passes. Only register worlds once every site is possible.
        let (worlds, captures): (Vec<_>, Vec<_>) = placements
            .into_iter()
            .map(|(world, m)| self.go.place(world, p.ply, &m))
            .unzip();
        let pending = if captures.iter().any(|v| !v.is_empty()) {
            Some(Measurement::Capture(captures))
        } else {
            (worlds.len() > self.limit).then_some(Measurement::Limit)
        };
        let mut used = p.state.used.clone();
        used.push((p.actor, sites.clone()));
        Ok(Position::new(
            State {
                worlds,
                used,
                pending,
                observed: None,
                passes: vec![],
            },
            1 - p.actor,
            p.ply + 1,
        ))
    }
    fn transition(&self, after: &Position<State>, m: &Move) -> Option<String> {
        (!after.state.passes.is_empty() && m.fields.contains_key("sites"))
            .then(|| "Involuntary pass".into())
    }
    fn outcomes(&self, p: &Position<State>) -> Vec<Chance> {
        p.state
            .pending
            .as_ref()
            .map_or_else(Vec::new, |m| m.outcomes(p.state.worlds.len()))
    }
    fn resolve(&self, p: &Position<State>, id: &str) -> Result<Position<State>> {
        let mut next = p.clone();
        let measurement = next
            .state
            .pending
            .take()
            .ok_or("This position has no measurement.")?;
        measurement.resolve(&mut next.state, id)?;
        if matches!(measurement, Measurement::End) {
            self.count(&mut next)
        } else if next.state.worlds.len() > self.limit {
            next.state.pending = Some(Measurement::Limit)
        }
        Ok(next)
    }
}
