mod liberties;
use super::*;
use crate::ai::{Evaluate, Evaluation, MoveSampler, Registration};

impl Go {
    pub(crate) fn control(&self, cells: &[u64]) -> Vec<u64> {
        let mut control = cells.to_vec();
        for (color, region) in self.territory(cells) {
            for i in region {
                control[i.index()] = color;
            }
        }
        control
    }

    /// Score from the configured ownership mapping. Reduce the influence of
    /// unsettled territory early, when one stone can surround a whole board.
    pub(crate) fn estimate(&self, world: &World) -> Vec<f32> {
        let scores = self.score(world).seats;
        let size = world.cells().len() as f64;
        let density = world.board.occupied() as f64 / size;
        let scale = size.sqrt().max(1.);
        relative_values(world, &scores, |lead| {
            libm::tanh(lead / scale) as f32 * (0.12 + 0.8 * density as f32)
        })
    }
}

/// Compare each active seat with its strongest remaining rival. The leader
/// faces the runner-up, including a tied leader when several seats share first.
fn relative_values(world: &World, scores: &[f64], value: impl Fn(f64) -> f32) -> Vec<f32> {
    let active = |i: usize| !world.resigned.contains(&Id::from(i));
    let (mut best, mut second) = (f64::NEG_INFINITY, f64::NEG_INFINITY);
    for (i, &s) in scores.iter().enumerate() {
        if active(i) {
            second = second.max(best.min(s));
            best = best.max(s);
        }
    }
    scores
        .iter()
        .enumerate()
        .map(|(i, &s)| {
            if !active(i) {
                return -1.;
            }
            let rival = if s == best && second.is_finite() {
                second
            } else {
                best
            };
            value(s - rival)
        })
        .collect()
}

fn sorted(ids: &[u64]) -> Vec<u64> {
    let mut ids = ids.to_vec();
    ids.sort_unstable();
    ids
}

impl Config {
    pub(super) fn common_rule_fields(&self) -> Value {
        let c = self;
        // Each turn's three color lists represent sets in Goes. Only the
        // order of turns, seats and stone IDs carries meaning here.
        let turns: Vec<_> = c
            .turns
            .iter()
            .map(|t| {
                json!({
                    "player":t.player,
                    "stones":sorted(&t.stones),
                    "protected":sorted(&t.protected),
                    "friendly":sorted(&t.friendly),
                })
            })
            .collect();
        json!({
            "seatCount":c.seat_count,
            "stoneCount":c.stones.len(),
            "turns":turns,
            "stoneOwners":c.stone_owners.iter().map(|row| sorted(row)).collect::<Vec<_>>(),
            "forcedPassOnly":c.forced_pass_only,
            "allowSuicide":c.allow_suicide,
            "scoreRule":c.score_rule,
            "komi":c.komi,
            "koRule":c.ko_rule,
        })
    }
}

impl Evaluate for Go {
    fn evaluators(&self) -> Vec<Registration<Self>> {
        vec![
            Registration::builtin("score-atari", "Score and atari", |_| {
                Box::new(Self::score_and_atari)
            }),
            Registration::builtin("liberties", "Liberties and pressure", |_| {
                Box::new(liberties::evaluate)
            }),
            Registration::neural("neural", "Neural network", self.encoder()),
        ]
    }

    fn samplers(&self) -> &'static [MoveSampler<Self>] {
        &[
            MoveSampler::RANDOM,
            MoveSampler {
                id: "random-no-eye-fill",
                pick: Self::random_no_eye_fill,
            },
        ]
    }

    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    fn opening_rules(&self, _: &Value) -> Value {
        let mut rules = self.config.common_rule_fields();
        rules["playerLimits"] = json!(self.config.player_limits);
        rules["globalLimits"] = json!(self.config.global_limits);
        rules["maxPlies"] = json!(self.config.max_plies);
        rules["setup"] = json!(self.config.setup);
        rules
    }

    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    fn terminal_labels(&self, p: &Position<State>) -> Option<Vec<usize>> {
        if !matches!(
            p.result.as_ref()?.kind,
            Termination::Passes | Termination::MoveLimit
        ) {
            return None;
        }
        let cells = p.state.world.cells();
        let mut classes: Vec<_> = cells.iter().map(|&color| color as usize).collect();
        for (color, region) in self.territory(cells) {
            for i in region {
                classes[i.index()] = self.config.stones.len() + color as usize;
            }
        }
        Some(classes)
    }

    fn ownership(&self, p: &Position<State>) -> Option<Vec<u64>> {
        Some(self.control(p.state.world.cells()))
    }
}

impl Go {
    /// A single empty point surrounded by one connected group of ours.
    /// Group roots include connections of any length, even outside the neighborhood.
    fn own_eye(&self, p: &Position<State>, site: usize) -> bool {
        let board = &p.state.world.board;
        let mut neighbors = self.info.board.adjacent(site);
        let Some(group) = neighbors.next().and_then(|i| board.group_at(i)) else {
            return false;
        };
        board.cells()[site] == 0
            && self.config.stone_owners[Id::new(group.color - 1).index()].contains(&p.actor.value())
            && neighbors.all(|i| board.group_root(i) == Some(group.root()))
    }

    fn random_no_eye_fill(
        &self,
        p: &Position<State>,
        prefix: &[usize],
        rng: &mut Sampler,
    ) -> Result<Choice> {
        let legal = &p.state.legal;
        if let Some(&site) = prefix.first() {
            let choices: Vec<_> = legal
                .placements
                .iter()
                .filter(|m| m.site() == site)
                .map(|m| self.complete_placement(p, m))
                .filter(|c| c.offsets().starts_with(prefix))
                .collect();
            if choices.is_empty() {
                return Err("No legal placement continues these selections.".into());
            }
            if self.own_eye(p, site)
                && (legal.pass_allowed
                    || legal.placements.iter().any(|m| !self.own_eye(p, m.site())))
            {
                return Err("The selected intersection is one of your eyes.".into());
            }
            return Ok(choices[rng.index(choices.len())].clone());
        }
        // Usually the first draw succeeds. On rejection, draw uniformly from
        // the remaining eligible placements without an unbounded retry loop.
        if !legal.placements.is_empty() {
            let candidate = &legal.placements[rng.index(legal.placements.len())];
            if !self.own_eye(p, candidate.site()) {
                return Ok(self.complete_placement(p, candidate));
            }
        }
        let choices: Vec<_> = legal
            .placements
            .iter()
            .filter(|m| !self.own_eye(p, m.site()))
            .collect();
        if !choices.is_empty() {
            return Ok(self.complete_placement(p, choices[rng.index(choices.len())]));
        }
        // Forced-pass-only rules can require filling an eye to continue.
        if legal.pass_allowed {
            Ok(Choice::pass())
        } else {
            self.random_move(p, &[], rng)
        }
    }

    fn score_and_atari(
        &self,
        p: &Position<State>,
        prefix: &[usize],
        actions: &[usize],
    ) -> Evaluation {
        let world = &p.state.world;
        let logits = actions
            .iter()
            .map(|&site| {
                if site == self.info.finish() {
                    return -1.5;
                }
                if !prefix.is_empty() {
                    return 0.;
                }
                let mut urgent = 0f32;
                let mut open = 0;
                for neighbor in self.info.board.adjacent(site) {
                    match world.board.group_at(neighbor) {
                        Some(group) if group.liberties.len() == 1 => {
                            urgent = urgent.max(1.0 + libm::logf(group.members.len() as f32));
                        }
                        None => open += 1,
                        _ => {}
                    }
                }
                urgent + libm::logf(open as f32 + 1.) * 0.45
            })
            .collect();
        Evaluation {
            values: self.estimate(world),
            logits,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::graph::Grid;

    fn setup(side: usize, friendly: &[usize], forced: bool) -> Go {
        let mut cells = vec![0; side * side];
        for &i in friendly {
            cells[i] = 2;
        }
        Go::new(json!({
            "board": Grid::square(side).graph().unwrap(),
            "seatCount": 2, "turns":[{"player":0,"stones":[2]}, {"player":1,"stones":[1]}],
            "stones":["#000000","#ffffff"], "stoneOwners":[[1],[0]],
            "setup": cells, "forcedPassOnly": forced,
        }))
        .unwrap()
    }

    #[test]
    fn eyes_require_one_connected_group_owned_by_the_actor() {
        let eye = |site, stones: &[usize]| {
            let game = setup(5, stones, false);
            let mut position = game.initial().unwrap();
            let own = game.own_eye(&position, site);
            position.actor = Id::from(1);
            assert!(!game.own_eye(&position, site));
            own
        };
        assert!(eye(0, &[1, 5, 6]));
        assert!(!eye(0, &[1, 5]));
        assert!(eye(2, &[1, 3, 7, 6, 8]));
        assert!(!eye(2, &[1, 3, 7, 6]));
        assert!(eye(12, &[7, 11, 13, 17, 6, 8, 16]));
        // Two missing diagonals. The bottom arm connects only by the detour through 20.
        assert!(!eye(12, &[7, 11, 13, 17, 6, 8, 10, 15, 21, 22]));
        assert!(eye(12, &[7, 11, 13, 17, 6, 8, 10, 15, 20, 21, 22]));
    }

    #[test]
    fn two_eyes_pass_unless_placement_is_required() {
        for forced in [false, true] {
            let game = setup(3, &[1, 2, 3, 4, 5, 6, 7], forced);
            let position = game.initial().unwrap();
            assert_eq!(position.state.legal.placements.len(), 2);
            let choice = game
                .random_no_eye_fill(&position, &[], &mut Sampler(1))
                .unwrap();
            assert_eq!(choice.selections.is_empty(), !forced);
            game.play(&position, &choice).unwrap();
        }
    }
}
