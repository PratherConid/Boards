use super::*;

/// Only the first four distinct liberties affect the move prior. The value
/// function uses the full group liberty sets.
#[derive(Default)]
struct Liberties {
    sites: [usize; 4],
    count: usize,
}
impl Liberties {
    fn full(&self) -> bool {
        self.count == self.sites.len()
    }
    fn add(&mut self, site: usize) {
        if !self.full() && !self.sites[..self.count].contains(&site) {
            self.sites[self.count] = site;
            self.count += 1;
        }
    }
}

#[derive(Default)]
struct Tactics {
    liberties: usize,
    access: f32,
    eye_cost: f32,
    guarded: bool,
    size: usize,
    joins: usize,
    contacts: usize,
    taken: usize,
    saved: usize,
    attacked: usize,
    defended: usize,
    harms_ally: bool,
}

pub(super) struct Prior<'a> {
    game: &'a Go,
    turn: &'a Turn,
    actor: usize,
    at: &'a [Option<Chain<'a>>],
    neighbors: Vec<Chain<'a>>,
    marked: Vec<bool>,
    last_ply: bool,
}

impl<'a> Prior<'a> {
    pub(super) fn new(game: &'a Go, p: &Position<State>, at: &'a [Option<Chain<'a>>]) -> Self {
        let turn = &game.rules().turns[p.ply % game.rules().counts.turns];
        Self {
            game,
            turn,
            actor: p.actor.index(),
            at,
            neighbors: Vec::new(),
            marked: vec![false; at.len()],
            last_ply: game
                .rules()
                .max_plies
                .is_some_and(|limit| p.ply as u64 + 1 >= limit),
        }
    }

    fn adjacent(&mut self, site: usize) -> (Liberties, f32) {
        for c in self.neighbors.drain(..) {
            self.marked[c.group.root().index()] = false;
        }
        let mut empty = Liberties::default();
        let mut access = 0.;
        for i in self.game.core.info.board.adjacent(site) {
            if let Some(c) = self.at[i] {
                if !std::mem::replace(&mut self.marked[c.group.root().index()], true) {
                    self.neighbors.push(c);
                }
            } else {
                // Every empty neighbor shares one unit across its incident
                // edges. A degree-one neighbor contributes all of it here.
                access += 1. / self.game.core.info.board.neighbors[i].len() as f32;
                empty.add(i);
            }
        }
        (empty, access)
    }

    /// A captured vertex can touch a joined group some distance from the
    /// move. Count it just once, even if several neighboring groups touch it.
    fn released(&self, libs: &mut Liberties, group: &Group, site: usize, stone: u64) {
        for j in &group.members {
            if libs.full() {
                break;
            }
            if self.game.core.info.board.adjacent(j.index()).any(|i| {
                i == site
                    || self.at[i].is_some_and(|c| {
                        c.group.color == stone && self.marked[c.group.root().index()]
                    })
            }) {
                libs.add(j.index());
            }
        }
    }

    /// Soft costs. A shared rim with an endangered chain may need a
    /// connecting move. Longer spaces may need a move to split them.
    fn eye_cost(&self, site: usize, stone: u64, empty: &Liberties) -> f32 {
        let Some(rim) = self.neighbors.first() else {
            return 0.;
        };
        if !rim.mine {
            return 0.;
        }
        if empty.count == 0 {
            if self.neighbors.len() == 1 {
                return 7.;
            }
            if self
                .neighbors
                .iter()
                .all(|c| c.group.color == rim.group.color && c.group.liberties.len() > 1)
            {
                return 6.;
            }
        }
        if empty.count == 1 && self.neighbors.len() == 1 && stone == rim.group.color {
            let other = empty.sites[0];
            let graph = &self.game.core.info.board;
            if graph.neighbors[other].len() > 1
                && graph.adjacent(other).all(|i| {
                    i == site || self.at[i].is_some_and(|c| c.group.root() == rim.group.root())
                })
            {
                return 3.5;
            }
        }
        0.
    }

    fn read(&mut self, m: Placement) -> Tactics {
        let stone = 1 + m.color_index() as u64;
        let can_take = !self.turn.friendly.contains(&stone);
        let (mut liberties, access) = self.adjacent(m.site());
        let mut outcome = Tactics {
            access,
            eye_cost: self.eye_cost(m.site(), stone, &liberties),
            guarded: self.turn.protected.contains(&stone),
            size: 1,
            ..Tactics::default()
        };
        for &chain in &self.neighbors {
            let g = chain.group;
            let n = g.members.len();
            let l = g.liberties.len();
            if g.color == stone {
                outcome.joins += 1;
                outcome.size += n;
                outcome.guarded |= chain.guarded;
                if l == 1 {
                    outcome.saved += n;
                }
                if l == 2 {
                    outcome.defended += n;
                }
                for v in &g.liberties {
                    if liberties.full() {
                        break;
                    }
                    if v.index() != m.site() {
                        liberties.add(v.index());
                    }
                }
                continue;
            }
            if !chain.mine && chain.scores {
                outcome.contacts += 1;
            }
            if !can_take || chain.guarded {
                continue;
            }
            if l == 1 {
                self.released(&mut liberties, g, m.site(), stone);
            }
            if chain.mine {
                outcome.harms_ally |= l <= 2;
            } else if chain.scores {
                if l == 1 {
                    outcome.taken += n;
                }
                if l == 2 {
                    outcome.attacked += n;
                }
            }
        }
        outcome.liberties = liberties.count;
        outcome
    }

    pub(super) fn weight(&mut self, m: Placement) -> f32 {
        let mut t = self.read(m);
        let scoring = &self.game.rules().scoring[m.color_index()];
        let mine = scoring.benefits(self.actor);
        let live = t.guarded || t.liberties > 1;
        if !mine || !live {
            t.saved = 0;
        }
        if !mine || (!t.guarded && t.liberties <= 2) {
            t.defended = 0;
        }
        let urgent = 3 * (t.taken + t.saved) + t.attacked + t.defended;
        let mut prior = libm::logf(1. + urgent as f32) + 0.16 * t.liberties as f32;
        if !mine {
            prior -= if scoring.has_beneficiary() { 4. } else { 2. };
        }
        prior -= t.eye_cost;
        if m.self_capture {
            prior -= 8.;
        } else if mine && !live && t.taken == 0 && !self.last_ply {
            // With no reply before the limit, leaving the new group in
            // atari is harmless. Actual self-captures still cost stones.
            prior -= 4. + libm::logf(t.size as f32);
        }
        if t.harms_ally {
            prior -= 4.;
        }
        if mine && t.joins >= 2 {
            prior += 0.35;
        }
        if t.contacts > 0 {
            prior += 0.5;
        }
        if t.contacts >= 2 {
            prior += 0.7;
        }
        // Diminishing returns keep hubs on irregular graphs from
        // overwhelming the capture, escape, and eye terms.
        prior += 1.8 * libm::logf(1. + t.access);
        prior / 1.5
    }
}

#[cfg(test)]
mod checks;
