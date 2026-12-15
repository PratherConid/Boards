//! Board mechanics only. The game supplies the same immutable graph to every state.
use super::regions::regions;
use crate::{graph::Graph, Id};
use std::{
    collections::{BTreeMap, BTreeSet},
    rc::Rc,
};

#[derive(Clone)]
pub(super) struct GoAlgoState {
    cells: Rc<[u64]>,
    groups: Rc<Groups>,
    occupied: usize,
}

// A group's representative is one of its vertices. Only occupied vertices have a root.
#[derive(Clone)]
struct Groups {
    roots: Vec<Id>,
    by_root: BTreeMap<Id, Rc<Group>>,
    without_liberties: BTreeSet<Id>,
}

#[derive(Clone, Default)]
pub(super) struct Group {
    pub color: u64,
    pub members: Vec<Id>,
    pub liberties: BTreeSet<Id>,
    // Adjacent stones of other colors. Turn-specific friendly colors can grant liberties.
    pub border: BTreeSet<Id>,
}

impl Group {
    pub fn root(&self) -> Id {
        self.members[0]
    }
}

#[derive(Debug, PartialEq)]
pub(super) struct Captured {
    pub site: Id,
    pub color: u64,
}

impl Groups {
    fn root(&self, site: usize) -> Id {
        self.roots[site]
    }

    fn insert(&mut self, group: Group) {
        let root = group.root();
        for &site in &group.members {
            self.roots[site.index()] = root;
        }
        if group.liberties.is_empty() {
            self.without_liberties.insert(root);
        }
        self.by_root.insert(root, Rc::new(group));
    }

    fn update_neighbor(&mut self, neighbor: usize, site: Id, occupied: bool) {
        let root = self.root(neighbor);
        let group = Rc::make_mut(self.by_root.get_mut(&root).unwrap());
        if occupied {
            group.liberties.remove(&site);
            group.border.insert(site);
            if group.liberties.is_empty() {
                self.without_liberties.insert(root);
            }
        } else {
            group.border.remove(&site);
            group.liberties.insert(site);
            self.without_liberties.remove(&root);
        }
    }
}

impl GoAlgoState {
    pub fn new(graph: &Graph, setup: &[u64]) -> Self {
        let mut groups = Groups {
            roots: vec![Id::default(); setup.len()],
            by_root: BTreeMap::new(),
            without_liberties: BTreeSet::new(),
        };
        let mut occupied = 0;
        for region in regions(setup, &graph.neighbors, |color| color != 0) {
            let (liberties, border) = region
                .border
                .into_iter()
                .partition(|&v| setup[v.index()] == 0);
            occupied += region.members.len();
            groups.insert(Group {
                color: region.color,
                members: region.members,
                liberties,
                border,
            });
        }
        Self {
            cells: setup.into(),
            groups: Rc::new(groups),
            occupied,
        }
    }

    pub fn cells(&self) -> &[u64] {
        &self.cells
    }

    pub fn shared_cells(&self) -> Rc<[u64]> {
        self.cells.clone()
    }

    pub fn occupied(&self) -> usize {
        self.occupied
    }

    pub fn group_root(&self, site: usize) -> Option<Id> {
        (self.cells[site] != 0).then(|| self.groups.root(site))
    }

    pub fn group_at(&self, site: usize) -> Option<&Group> {
        self.group_root(site)
            .map(|root| self.groups.by_root[&root].as_ref())
    }

    pub fn groups(&self) -> impl Iterator<Item = &Group> {
        self.groups.by_root.values().map(Rc::as_ref)
    }

    pub fn without_liberties(&self) -> impl Iterator<Item = &Group> {
        self.groups
            .without_liberties
            .iter()
            .map(|id| self.groups.by_root[id].as_ref())
    }

    /// Place on an empty vertex without resolving captures or rejecting suicide.
    pub fn raw_place(&self, graph: &Graph, site: usize, color: u64) -> Self {
        assert!(self.cells[site] == 0 && color != 0);
        let mut next = self.clone();
        Rc::make_mut(&mut next.cells)[site] = color;
        next.occupied += 1;
        let groups = Rc::make_mut(&mut next.groups);
        let mut joined = Group {
            color,
            members: vec![Id::from(site)],
            ..Group::default()
        };
        for &i in &graph.neighbors[site] {
            if self.cells[i.index()] == 0 {
                joined.liberties.insert(i);
            } else if self.cells[i.index()] == color {
                // A group can touch the new stone along several edges.
                let root = groups.root(i.index());
                if let Some(old) = groups.by_root.remove(&root) {
                    joined.members.extend(&old.members);
                    joined.liberties.extend(&old.liberties);
                    joined.border.extend(&old.border);
                }
            } else {
                joined.border.insert(i);
                groups.update_neighbor(i.index(), site.into(), true);
            }
        }
        joined.liberties.remove(&Id::from(site));
        groups.insert(joined);
        next
    }

    /// Select the whole capture set before releasing any liberties. The color
    /// predicate can describe a set or its complement without allocating either.
    pub fn capture(self, graph: &Graph, colors: impl Fn(u64) -> bool) -> (Self, Vec<Captured>) {
        self.capture_where(graph, |group, _| colors(group.color))
    }

    pub fn capture_where(
        mut self,
        graph: &Graph,
        eligible: impl Fn(&Group, &[u64]) -> bool,
    ) -> (Self, Vec<Captured>) {
        let roots: Vec<_> = self
            .without_liberties()
            .filter(|g| eligible(g, &self.cells))
            .map(Group::root)
            .collect();
        if roots.is_empty() {
            return (self, vec![]);
        }

        let cells = Rc::make_mut(&mut self.cells);
        let groups = Rc::make_mut(&mut self.groups);
        let mut captured = vec![];
        for root in roots {
            let group = groups.by_root.remove(&root).unwrap();
            groups.without_liberties.remove(&root);
            for &site in &group.members {
                cells[site.index()] = 0;
                captured.push(Captured {
                    site,
                    color: group.color,
                });
            }
        }
        self.occupied -= captured.len();
        for stone in &captured {
            for i in graph.adjacent(stone.site.index()) {
                if cells[i] != 0 {
                    groups.update_neighbor(i, stone.site, false);
                }
            }
        }
        (self, captured)
    }
}
