mod liberties;
use super::*;
use crate::ai::{Evaluate, Evaluation, Forecast, MoveSampler, Registration};

impl GoCore {
    pub(crate) fn control(&self, cells: &[u64]) -> Vec<u64> {
        let mut control = cells.to_vec();
        for (color, region) in self.territory(cells) {
            for i in region {
                control[i.index()] = color;
            }
        }
        control
    }

    /// Score from the configured weights. Reduce the influence of
    /// unsettled territory early, when one stone can surround a whole board.
    pub(crate) fn estimate(&self, world: &World) -> Forecast {
        let scores = self.score(world).seats;
        let size = world.cells().len() as f64;
        let density = world.board.occupied() as f64 / size;
        let scale = size.sqrt().max(1.);
        utility::forecast(scores, |lead| {
            libm::tanh(lead / scale) as f32 * (0.12 + 0.8 * density as f32)
        })
    }
}

impl Evaluate for Go {
    type Utility = GoUtility;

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
    fn terminal_data(&self, p: &Position<State>) -> crate::ai::TerminalData {
        let world = &p.state.world;
        let score = self.core.score(world);
        let counts = &score.counts;
        let mut data = crate::ai::TerminalData {
            counts: vec![
                ("stones", counts.iter().map(|c| c.stones).collect()),
                ("territories", counts.iter().map(|c| c.territory).collect()),
            ],
            ..Default::default()
        };
        // A resignation has observable counts but no final points or ownership labels.
        if p.result.as_ref().is_some_and(utility::scored) {
            // Goes scales each point error by color count / actual vertex count.
            data.score_scale = counts.len() as f32 / world.cells().len() as f32;
            data.ownership = Some(
                world
                    .cells()
                    .iter()
                    .zip(score.territory)
                    .map(|(&stone, owner)| {
                        if owner == 0 {
                            stone as usize
                        } else {
                            counts.len() + owner as usize
                        }
                    })
                    .collect(),
            );
        }
        data
    }

    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    fn occupancy(state: &State) -> Option<&[u64]> {
        Some(state.world.cells())
    }

    fn ownership(&self, p: &Position<State>) -> Option<Vec<u64>> {
        Some(self.core.control(p.state.world.cells()))
    }
}

impl Go {
    /// A single empty point surrounded by one connected group of ours.
    /// Group roots include connections of any length, even outside the neighborhood.
    fn own_eye(&self, p: &Position<State>, site: usize) -> bool {
        let board = &p.state.world.board;
        let mut neighbors = self.core.info.board.adjacent(site);
        let Some(group) = neighbors.next().and_then(|i| board.group_at(i)) else {
            return false;
        };
        board.cells()[site] == 0
            && self.rules().scoring[Id::new(group.color - 1).index()].benefits(p.actor.index())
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
                if site == self.core.info.finish() {
                    return -1.5;
                }
                if !prefix.is_empty() {
                    return 0.;
                }
                let mut urgent = 0f32;
                let mut open = 0;
                for neighbor in self.core.info.board.adjacent(site) {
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
            forecast: self.core.estimate(world),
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
            "cleg": {"source":format!("rectB({side},{side});"),"seed":0},
            "seatCount": 2, "turns":[{"player":0,"stones":[2]}, {"player":1,"stones":[1]}],
            "stones":["#000000","#ffffff"],
            "scoring":[
                {"stones":[0,1],"territory":[0,1],"captures":[[0,0],[0,0]]},
                {"stones":[1,0],"territory":[1,0],"captures":[[0,0],[0,0]]}
            ],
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
