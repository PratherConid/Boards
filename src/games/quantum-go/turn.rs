//! Only the current placement can create contact. A resolution can break it,
//! so check each queued group again before requesting a choice.
use super::*;
use std::collections::VecDeque;

#[derive(Clone)]
pub(super) struct Group {
    pub owner: usize,
    pub number: usize,
    // Placement input sorts these sites. Resolution reduces them to one site.
    pub sites: Vec<usize>,
}

impl Group {
    fn in_contact(&self, game: &Quantum, cells: &[usize]) -> bool {
        let graph = &game.info().board;
        self.sites.iter().any(|&site| {
            graph.neighbors[site].iter().any(|&neighbor| {
                // Adjacent sites within this placement never trigger one another.
                game.relevant_stone(self.owner, cells[neighbor])
                    && self.sites.binary_search(&neighbor).is_err()
            })
        })
    }
}

#[derive(Clone)]
pub(super) struct Turn {
    pub cells: Vec<usize>,
    pub groups: Vec<Group>,
    queue: VecDeque<usize>,
}

impl Turn {
    pub fn place(game: &Quantum, p: &Position<State>, sites: &[usize]) -> Self {
        let State { world, groups, .. } = &p.state;
        let graph = &game.info().board;
        let mut cells = world.cells().to_vec();
        let mut adjacent = vec![false; cells.len()];
        for &site in sites {
            cells[site] = p.actor + 1;
            for &neighbor in &graph.neighbors[site] {
                adjacent[neighbor] = true;
            }
        }
        let mut queue = VecDeque::new();
        let seats = game.info().seats.len();
        // Visit the mover's older groups on their seat's turn, oldest first.
        let first = match game.order {
            ResolutionOrder::OpponentsFirst => 1,
            ResolutionOrder::MoverFirst => 0,
        };
        for offset in first..first + seats {
            let owner = (p.actor + offset) % seats;
            if !game.relevant_stone(p.actor, owner + 1) {
                continue;
            }
            for (i, group) in groups.iter().enumerate() {
                if group.owner == owner && group.sites.iter().any(|&v| adjacent[v]) {
                    queue.push_back(i);
                }
            }
        }
        // A single stone can force other groups to resolve, but is fixed itself.
        if sites.len() > 1 {
            let placed = groups.len();
            match game.order {
                ResolutionOrder::OpponentsFirst => queue.push_back(placed),
                ResolutionOrder::MoverFirst => queue.push_front(placed),
            }
        }
        // Stable short labels make neighboring placements distinguishable.
        let mut taken = vec![false; groups.len() + 1];
        for group in groups.iter() {
            if group.number <= taken.len() {
                taken[group.number - 1] = true;
            }
        }
        let number = taken.iter().position(|&used| !used).unwrap() + 1;
        let mut groups = groups.to_vec();
        groups.push(Group {
            owner: p.actor,
            number,
            sites: sites.to_vec(),
        });
        let mut turn = Self {
            cells,
            groups,
            queue,
        };
        turn.skip_separated(game);
        turn
    }

    pub fn active(&self) -> Option<&Group> {
        self.queue.front().map(|&i| &self.groups[i])
    }

    pub fn discard_placement(&mut self) {
        let placed = self.groups.pop().expect("a turn always has a new group");
        for site in placed.sites {
            self.cells[site] = 0;
        }
    }

    fn skip_separated(&mut self, game: &Quantum) {
        while let Some(group) = self.active() {
            if group.in_contact(game, &self.cells) {
                break;
            }
            self.queue.pop_front();
        }
    }

    pub fn keep(&mut self, game: &Quantum, site: usize) -> Result<()> {
        let index = self.queue.pop_front().ok_or("No group needs resolution.")?;
        let group = &mut self.groups[index];
        if !group.sites.contains(&site) {
            return Err("Choose a stone in the highlighted group.".into());
        }
        for &other in &group.sites {
            if other != site {
                self.cells[other] = 0;
            }
        }
        group.sites = vec![site];
        self.skip_separated(game);
        Ok(())
    }
}
