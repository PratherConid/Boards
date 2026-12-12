use super::{history::History, regions::regions, Go, World};
use std::collections::BTreeSet;

#[derive(Clone)]
pub struct Placement {
    pub site: usize,
    pub stone: usize,
    pub removed: Vec<usize>,
}
#[derive(Default, Clone)]
pub struct Legal {
    pub placements: Vec<Placement>,
    pub pass_captures: Vec<usize>,
}

impl Go {
    pub fn legal(&self, world: &World, ply: usize, targets: Option<&[usize]>) -> Legal {
        let cfg = &self.config;
        let t = &cfg.turns[ply % cfg.turns.len()];
        let next_slot = (ply + 1) % cfg.turns.len();
        let neighbors = &self.info.board.neighbors;
        let cells = &world.history.cells;
        let groups: Vec<_> = regions(cells, neighbors)
            .into_iter()
            .filter(|r| r.color != 0)
            .collect();
        let mut at = vec![None; cells.len()];
        let mut dead = vec![];
        let mut liberties = vec![];
        let mut legal = Legal::default();
        for (index, g) in groups.iter().enumerate() {
            for &i in &g.members {
                at[i] = Some(index)
            }
            let count = g
                .border
                .iter()
                .filter(|&&i| cells[i] == 0 || t.friendly.contains(&cells[i]))
                .count();
            liberties.push(count);
            if count == 0 && !t.protected.contains(&g.color) {
                dead.push(g);
                legal.pass_captures.extend(&g.members);
            }
        }
        if world.resigned.contains(&t.player) {
            return legal;
        }
        for &stone in &t.stones {
            let k = stone - 1;
            if cfg.global_limits[k].is_some_and(|n| world.totals[k] >= n)
                || cfg.player_limits[k][t.player]
                    .is_some_and(|n| world.placements[k][t.player] >= n)
            {
                continue;
            }
            let early: BTreeSet<_> = legal
                .pass_captures
                .iter()
                .copied()
                .filter(|&i| cells[i] != stone)
                .collect();
            for (site, &cell) in cells.iter().enumerate() {
                if cell != 0 || targets.is_some_and(|s| !s.contains(&site)) {
                    continue;
                }
                let adjacent: BTreeSet<_> = neighbors[site].iter().filter_map(|&i| at[i]).collect();
                let mut removed = BTreeSet::new();
                let mut own = vec![];
                let mut survives = neighbors[site].iter().any(|&i| cells[i] == 0);
                for i in adjacent {
                    let group = &groups[i];
                    if group.color == stone {
                        own.push(group);
                        survives |= liberties[i] > 1 || !group.border.is_disjoint(&early);
                    } else if !t.friendly.contains(&stone)
                        && !t.protected.contains(&group.color)
                        && liberties[i] == 1
                    {
                        removed.extend(group.members.iter().copied());
                    }
                }
                if !survives && removed.is_empty() && !t.protected.contains(&stone) {
                    if !cfg.allow_suicide {
                        continue;
                    }
                    removed.insert(site);
                    for group in own {
                        removed.extend(&group.members)
                    }
                }
                // Goes checks ko before clearing groups that already lacked liberties.
                if world.history.repeats(
                    cfg.ko_rule,
                    next_slot,
                    site,
                    stone,
                    &removed.iter().copied().collect::<Vec<_>>(),
                ) {
                    continue;
                }
                for group in dead.iter().filter(|g| g.color == stone) {
                    if group.border.is_disjoint(&removed) && group.border.is_disjoint(&early) {
                        removed.extend(&group.members)
                    }
                }
                removed.extend(&early);
                legal.placements.push(Placement {
                    site,
                    stone,
                    removed: removed.into_iter().collect(),
                });
            }
        }
        legal
    }

    pub fn advance(
        &self,
        world: &World,
        ply: usize,
        placement: Option<&Placement>,
        pass_captures: &[usize],
    ) -> World {
        let mut next = world.clone();
        let mut cells = world.history.cells.clone();
        let t = &self.config.turns[ply % self.config.turns.len()];
        let removed = if let Some(m) = placement {
            cells[m.site] = m.stone;
            next.placements[m.stone - 1][t.player] += 1;
            next.totals[m.stone - 1] += 1;
            next.passes = 0;
            &m.removed[..]
        } else {
            next.passes += 1;
            pass_captures
        };
        for &i in removed {
            cells[i] = 0
        }
        next.captures[t.player] += removed.len();
        next.history = History::new(
            cells,
            (ply + 1) % self.config.turns.len(),
            Some(world.history.clone()),
        );
        next
    }
}
