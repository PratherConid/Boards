use super::{
    algo::{Captured, GoAlgoState, Group},
    config::Turn,
    history::{Played, Repetition},
    Go, World,
};
use crate::Id;
use std::collections::BTreeSet;

#[derive(Clone, Copy)]
pub struct Placement {
    site: Id,
    stone: u64,
    pub(super) self_capture: bool,
    pub(super) revisit: bool,
}

impl Placement {
    pub fn site(self) -> usize {
        self.site.index()
    }
    pub(super) fn color_index(self) -> usize {
        Id::new(self.stone - 1).index()
    }
}

#[derive(Default, Clone)]
pub(super) struct Legal {
    pub placements: Box<[Placement]>,
    pub pass_allowed: bool,
}

impl Turn {
    // The border is a set of other-color vertices. A friendly vertex touching
    // several members of this group contributes exactly one liberty.
    fn friendly_border<'a>(
        &'a self,
        group: &'a Group,
        cells: &'a [u64],
    ) -> impl Iterator<Item = &'a Id> {
        group
            .border
            .iter()
            .filter(|i| self.friendly.contains(&cells[i.index()]))
    }

    fn has_friendly_border(&self, group: &Group, cells: &[u64]) -> bool {
        !self.friendly.is_empty() && self.friendly_border(group, cells).next().is_some()
    }

    pub(super) fn liberty_count(&self, group: &Group, cells: &[u64]) -> usize {
        let empty = group.liberties.len();
        if self.friendly.is_empty() {
            return empty;
        }
        empty + self.friendly_border(group, cells).count()
    }

    pub(super) fn capturable(&self, group: &Group, cells: &[u64]) -> bool {
        !self.protected.contains(&group.color) && !self.has_friendly_border(group, cells)
    }
}

// A group with no liberties cannot touch an empty placement site. For a given
// color, start with the same cleanup for every site. Only a capture that opens
// a liberty for one of our groups can change this list.
struct Cleanup<'a> {
    sites: Vec<Id>,
    opponents: usize,
    own: Vec<&'a Group>,
}

impl<'a> Cleanup<'a> {
    fn new(stone: u64, dead: &[&'a Group], dead_sites: &BTreeSet<Id>) -> Self {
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

    fn resolve<'b>(&'b self, removed: &'b mut Vec<Id>, self_capture: bool) -> &'b [Id] {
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
        let pass_allowed = !self.rules().forced_pass_only || placements.is_empty();
        Legal {
            placements: placements.into_boxed_slice(),
            pass_allowed,
        }
    }

    /// Read only the groups touching each candidate.
    fn placements(&self, world: &World, ply: usize) -> Vec<Placement> {
        let cfg = self.rules();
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
        let mut ko = world
            .history
            .check(&world.board, (ply + 1) % cfg.turns.len());
        let mut legal = vec![];
        let mut removed = vec![];
        let mut adjacent: Vec<&Group> = vec![];
        for &stone in &t.stones {
            let k = Id::new(stone - 1).index();
            if cfg.global_limits[k].is_some_and(|n| world.totals[k] >= n)
                || cfg.player_limits[k][t.player.index()]
                    .is_some_and(|n| world.placements[k][t.player.index()] >= n)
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
                adjacent.extend(
                    neighbors
                        .iter()
                        .filter_map(|&i| world.board.group_at(i.index())),
                );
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
                    removed.push(site.into());
                    for group in adjacent.iter().filter(|g| g.color == stone) {
                        removed.extend(&group.members);
                    }
                }
                let captures = cleanup.resolve(&mut removed, self_capture);
                let revisit = match ko.classify(site, stone, captures) {
                    Repetition::Forbidden => continue,
                    Repetition::Allowed => true,
                    Repetition::New => false,
                };
                legal.push(Placement {
                    site: site.into(),
                    stone,
                    self_capture,
                    revisit,
                });
            }
        }
        legal
    }

    fn capture(
        &self,
        board: GoAlgoState,
        t: &Turn,
        except: Option<u64>,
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

    pub(super) fn place(
        &self,
        world: &World,
        ply: usize,
        m: &Placement,
        color_action: Option<Id>,
    ) -> World {
        let t = &self.rules().turns[ply % self.rules().turns.len()];
        let graph = &self.info.board;
        let stone = m.stone;
        let placed = world.board.raw_place(graph, m.site(), stone);
        let (board, mut removed) = self.capture(placed, t, Some(stone));

        // Check our groups only after opposing captures have restored liberties.
        // Friendly liberties of the merged group are assessed before placement.
        // Other groups of this color may already have been dead at turn start.
        let (board, own) = board.capture_where(graph, |g, cells| {
            if g.members.contains(&m.site) {
                m.self_capture
            } else {
                g.color == stone && t.capturable(g, cells)
            }
        });
        removed.extend(own);
        let played = Played::Place {
            site: m.site,
            color_action,
        };
        self.commit_placement(world, ply, board, &removed, stone, Some(played))
    }

    fn commit_placement(
        &self,
        world: &World,
        ply: usize,
        board: GoAlgoState,
        captures: &[Captured],
        stone: u64,
        played: Option<Played>,
    ) -> World {
        let actor = self.rules().turns[ply % self.rules().turns.len()]
            .player
            .index();
        let mut next = self.advance(world, ply, board, captures, played);
        let k = Id::new(stone - 1).index();
        next.placements[k][actor] += 1;
        next.totals[k] += 1;
        next.passes = 0;

        next
    }

    /// Commit a simultaneous change after the caller has settled all site choices.
    /// Each seat owns one color. Discarded alternatives are absent before capture.
    pub fn settle_sites(
        &self,
        world: &World,
        ply: usize,
        cells: &[u64],
    ) -> Result<World, &'static str> {
        let graph = &self.info.board;
        let turns = &self.rules().turns;
        let actor = turns[ply % turns.len()].player.value();
        let board = GoAlgoState::new(graph, cells);
        let (board, removed) = board.capture(graph, |color| color != actor + 1);
        if board.without_liberties().next().is_some() {
            return Err("Suicide");
        }
        let slot = (ply + 1) % turns.len();
        if world
            .history
            .check(&world.board, slot)
            .repeats_board(&board)
        {
            return Err("Superko");
        }
        Ok(self.commit_placement(world, ply, board, &removed, actor + 1, None))
    }

    /// Losing alternatives to resolution changes occupancy without scoring captures.
    pub fn pass_after_removals(&self, world: &World, ply: usize, cells: &[u64]) -> World {
        let board = GoAlgoState::new(&self.info.board, cells);
        self.commit_pass(world, ply, board, &[])
    }

    pub fn pass(&self, world: &World, ply: usize, cleanup: bool) -> World {
        let t = &self.rules().turns[ply % self.rules().turns.len()];
        let (board, removed) = if cleanup {
            self.capture(world.board.clone(), t, None)
        } else {
            (world.board.clone(), vec![])
        };
        self.commit_pass(world, ply, board, &removed)
    }

    fn commit_pass(
        &self,
        world: &World,
        ply: usize,
        board: GoAlgoState,
        captures: &[Captured],
    ) -> World {
        let mut next = self.advance(world, ply, board, captures, Some(Played::Pass));
        next.passes += 1;
        next
    }

    fn advance(
        &self,
        world: &World,
        ply: usize,
        board: GoAlgoState,
        captures: &[Captured],
        played: Option<Played>,
    ) -> World {
        let turns = &self.rules().turns;
        let mut next = world.clone();
        next.history = world
            .history
            .advance(&board, (ply + 1) % turns.len(), played);
        next.board = board;
        let actor = turns[ply % turns.len()].player.index();
        for captured in captures {
            next.captures[Id::new(captured.color - 1).index()][actor] += 1;
        }
        next
    }
}
