use super::{
    algo::{Captured, GoAlgoState, Group},
    config::Turn,
    Go, World,
};
use std::collections::BTreeSet;

// Graph and configuration limits fit in u16 and u32 respectively. These
// entries persist for every ply, including the many empty sites at the root.
#[derive(Clone, Copy)]
pub struct Placement {
    site: u16,
    stone: u32,
    self_capture: bool,
}

impl Placement {
    pub fn site(self) -> usize {
        self.site.into()
    }
    pub(super) fn stone(self) -> usize {
        self.stone as usize
    }
}

#[derive(Default, Clone)]
pub(super) struct Legal {
    pub placements: Box<[Placement]>,
    pub pass_allowed: bool,
}

impl Turn {
    fn has_friendly_border(&self, group: &Group, cells: &[usize]) -> bool {
        !self.friendly.is_empty()
            && group
                .border
                .iter()
                .any(|&i| self.friendly.contains(&cells[i]))
    }

    fn capturable(&self, group: &Group, cells: &[usize]) -> bool {
        !self.protected.contains(&group.color) && !self.has_friendly_border(group, cells)
    }
}

// A group with no liberties cannot touch an empty placement site. For a given
// color, start with the same cleanup for every site. Only a capture that opens
// a liberty for one of our groups can change this list.
struct Cleanup<'a> {
    sites: Vec<usize>,
    opponents: usize,
    own: Vec<&'a Group>,
}

impl<'a> Cleanup<'a> {
    fn new(stone: usize, dead: &[&'a Group], dead_sites: &BTreeSet<usize>) -> Self {
        let mut sites = vec![];
        let mut own = vec![];
        for &group in dead {
            if group.color != stone {
                sites.extend(&group.members);
            } else if group.border.is_disjoint(dead_sites) {
                // Removing the other colors does not by itself rescue this group.
                own.push(group);
            }
        }
        let opponents = sites.len();
        sites.extend(own.iter().flat_map(|g| &g.members));
        Self {
            sites,
            opponents,
            own,
        }
    }

    fn resolve<'b>(&'b self, removed: &'b mut Vec<usize>, self_capture: bool) -> &'b [usize] {
        if removed.is_empty() {
            return &self.sites;
        }
        if self_capture || self.own.is_empty() {
            removed.extend(&self.sites);
        } else {
            let direct = removed.len();
            removed.extend(&self.sites[..self.opponents]);
            for group in &self.own {
                if !removed[..direct].iter().any(|i| group.border.contains(i)) {
                    removed.extend(&group.members);
                }
            }
        }
        removed
    }
}

impl Go {
    pub(super) fn legal(&self, world: &World, ply: usize) -> Legal {
        let placements = self.placements(world, ply);
        let pass_allowed = !self.config.forced_pass_only || placements.is_empty();
        Legal {
            placements: placements.into_boxed_slice(),
            pass_allowed,
        }
    }

    /// Read only the groups touching each candidate.
    fn placements(&self, world: &World, ply: usize) -> Vec<Placement> {
        let cfg = &self.config;
        let t = &cfg.turns[ply % cfg.turns.len()];
        if world.resigned.contains(&t.player) {
            return vec![];
        }
        let cells = world.cells();
        let dead: Vec<_> = world
            .board
            .without_liberties()
            .filter(|g| t.capturable(g, cells))
            .collect();
        let dead_sites: BTreeSet<_> = dead
            .iter()
            .flat_map(|g| g.members.iter().copied())
            .collect();
        let mut ko = self
            .history
            .check(&world.board, &world.history, (ply + 1) % cfg.turns.len());
        let mut legal = vec![];
        let mut removed = vec![];
        let mut adjacent: Vec<&Group> = vec![];
        for &stone in &t.stones {
            let k = stone - 1;
            if cfg.global_limits[k].is_some_and(|n| world.totals[k] >= n)
                || cfg.player_limits[k][t.player]
                    .is_some_and(|n| world.placements[k][t.player] >= n)
            {
                continue;
            }
            let cleanup = Cleanup::new(stone, &dead, &dead_sites);
            for site in 0..cells.len() {
                if cells[site] != 0 {
                    continue;
                }
                removed.clear();
                adjacent.clear();
                let neighbors = &self.info.board.neighbors[site];
                adjacent.extend(neighbors.iter().filter_map(|&i| world.board.group_at(i)));
                let touches_empty = adjacent.len() < neighbors.len();
                adjacent.sort_unstable_by_key(|g| g.root());
                adjacent.dedup_by_key(|g| g.root());
                let mut survives = touches_empty || t.protected.contains(&stone);
                for group in &adjacent {
                    if group.color == stone {
                        survives |= group.liberties.len() > 1
                            || t.has_friendly_border(group, cells)
                            || !group.border.is_disjoint(&dead_sites);
                    } else if group.liberties.len() == 1
                        && !t.friendly.contains(&stone)
                        && t.capturable(group, cells)
                    {
                        removed.extend(&group.members);
                    }
                }
                let self_capture = !survives && removed.is_empty();
                if self_capture {
                    if !cfg.allow_suicide {
                        continue;
                    }
                    removed.push(site);
                    for group in adjacent.iter().filter(|g| g.color == stone) {
                        removed.extend(&group.members);
                    }
                }
                let captures = cleanup.resolve(&mut removed, self_capture);
                if !ko.repeats(site, stone, captures) {
                    legal.push(Placement {
                        site: u16::try_from(site).expect("validated board size"),
                        stone: u32::try_from(stone).expect("validated stone count"),
                        self_capture,
                    });
                }
            }
        }
        legal
    }

    fn capture(
        &self,
        board: GoAlgoState,
        t: &Turn,
        except: Option<usize>,
    ) -> (GoAlgoState, Vec<Captured>) {
        if t.friendly.is_empty() {
            return board.capture(&self.info.board, |color| {
                Some(color) != except && !t.protected.contains(&color)
            });
        }
        board.capture_where(&self.info.board, |group, cells| {
            Some(group.color) != except && t.capturable(group, cells)
        })
    }

    pub(super) fn place(&self, world: &World, ply: usize, m: &Placement) -> World {
        let t = &self.config.turns[ply % self.config.turns.len()];
        let graph = &self.info.board;
        let stone = m.stone();
        let placed = world.board.raw_place(graph, m.site(), stone);
        let (board, mut removed) = self.capture(placed, t, Some(stone));

        // Check our groups only after opposing captures have restored liberties.
        // Friendly liberties of the merged group are assessed before placement.
        // Other groups of this color may already have been dead at turn start.
        let (board, own) = board.capture_where(graph, |g, cells| {
            if g.members.contains(&m.site()) {
                m.self_capture
            } else {
                g.color == stone && t.capturable(g, cells)
            }
        });
        removed.extend(own);
        self.commit_placement(world, ply, board, removed.len(), stone)
    }

    fn commit_placement(
        &self,
        world: &World,
        ply: usize,
        board: GoAlgoState,
        captures: usize,
        stone: usize,
    ) -> World {
        let actor = self.config.turns[ply % self.config.turns.len()].player;
        let mut next = self.advance(world, ply, board, captures);
        next.placements[stone - 1][actor] += 1;
        next.totals[stone - 1] += 1;
        next.passes = 0;

        next
    }

    /// Commit a simultaneous change after the caller has settled all site choices.
    /// Each seat owns one color. Discarded alternatives are absent before capture.
    pub fn settle_sites(
        &self,
        world: &World,
        ply: usize,
        cells: &[usize],
    ) -> Result<World, &'static str> {
        let graph = &self.info.board;
        let turns = &self.config.turns;
        let actor = turns[ply % turns.len()].player;
        let board = GoAlgoState::new(graph, cells);
        let (board, removed) = board.capture(graph, |color| color != actor + 1);
        if board.without_liberties().next().is_some() {
            return Err("Suicide");
        }
        let slot = (ply + 1) % turns.len();
        if self
            .history
            .check(&world.board, &world.history, slot)
            .repeats_board(&board)
        {
            return Err("Superko");
        }
        Ok(self.commit_placement(world, ply, board, removed.len(), actor + 1))
    }

    /// Losing alternatives to resolution changes occupancy without scoring captures.
    pub fn pass_after_removals(&self, world: &World, ply: usize, cells: &[usize]) -> World {
        let board = GoAlgoState::new(&self.info.board, cells);
        self.commit_pass(world, ply, board, 0)
    }

    pub fn pass(&self, world: &World, ply: usize, cleanup: bool) -> World {
        let t = &self.config.turns[ply % self.config.turns.len()];
        let (board, removed) = if cleanup {
            self.capture(world.board.clone(), t, None)
        } else {
            (world.board.clone(), vec![])
        };
        self.commit_pass(world, ply, board, removed.len())
    }

    fn commit_pass(&self, world: &World, ply: usize, board: GoAlgoState, captures: usize) -> World {
        let mut next = self.advance(world, ply, board, captures);
        next.passes += 1;
        next
    }

    fn advance(&self, world: &World, ply: usize, board: GoAlgoState, captures: usize) -> World {
        let turns = &self.config.turns;
        let mut next = world.clone();
        next.history = self
            .history
            .record(&board, (ply + 1) % turns.len(), Some(&world.history));
        next.board = board;
        next.captures[turns[ply % turns.len()].player] += captures;
        next
    }
}
