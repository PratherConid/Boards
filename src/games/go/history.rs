//! Exact repetition keys are shared by all branches of one game. Only played
//! positions get IDs. A candidate can only look up an existing key.
use super::{algo::GoAlgoState, config::Ko, id_set::IdSet};
use std::{
    cell::{Ref, RefCell},
    collections::BTreeMap,
    rc::Rc,
};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
struct PositionId(u64);

// Slot and occupied count cheaply rule out most lookups. Within a bucket
// equality is exact, including every vertex and its full color number.
type Bucket = BTreeMap<Rc<[u64]>, PositionId>;
#[derive(Default)]
struct Index {
    buckets: BTreeMap<(usize, usize), Bucket>,
    next: u64,
}

pub(super) struct HistoryManager {
    rule: Ko,
    index: RefCell<Index>,
}

/// Superko checks placements. Passes are exempt, so even a forced pass can
/// revisit an ID already in `seen`. Recording it again leaves the set unchanged.
///
/// On an empty line A-B-C-D with situational superko and Black first, play
/// B, D, C, pass, A, D, B, pass. Both passes are forced. Plies 2 and 8 have
/// Black on B, White on D, and Black to move. C is legal after ply 2. After
/// ply 8, playing C would recreate the situation at ply 3. A legal move cache
/// keyed only by `current` would miss this difference.
#[derive(Clone)]
pub(super) struct History {
    current: PositionId,
    previous: Option<PositionId>,
    seen: IdSet,
}

impl HistoryManager {
    pub fn new(rule: Ko) -> Self {
        Self {
            rule,
            index: RefCell::default(),
        }
    }

    fn slot(&self, slot: usize) -> usize {
        if self.rule == Ko::Situational {
            slot
        } else {
            0
        }
    }

    pub fn record(&self, board: &GoAlgoState, slot: usize, parent: Option<&History>) -> History {
        let Index { buckets, next } = &mut *self.index.borrow_mut();
        let bucket = buckets
            .entry((self.slot(slot), board.occupied()))
            .or_default();
        let current = *bucket.entry(board.shared_cells()).or_insert_with(|| {
            let id = PositionId(*next);
            *next += 1;
            id
        });
        let mut seen = parent.map(|h| h.seen.clone()).unwrap_or_default();
        if self.rule != Ko::Simple {
            seen.insert(current.0);
        }
        History {
            current,
            previous: parent.map(|h| h.current),
            seen,
        }
    }

    // The store truncates a suffix. IDs are allocated in commit order, so all
    // IDs up to the largest retained one still have their original position.
    pub fn after_rollback<'a>(&self, retained: impl Iterator<Item = &'a History>) {
        let next = retained.map(|h| h.current.0 + 1).max().unwrap_or(0);
        let mut index = self.index.borrow_mut();
        index.buckets.retain(|_, bucket| {
            bucket.retain(|_, id| id.0 < next);
            !bucket.is_empty()
        });
        index.next = next;
    }

    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.index
            .borrow()
            .buckets
            .values()
            .map(BTreeMap::len)
            .sum()
    }

    pub fn check<'a>(
        &'a self,
        board: &'a GoAlgoState,
        history: &'a History,
        slot: usize,
    ) -> KoCheck<'a> {
        KoCheck {
            index: self.index.borrow(),
            slot: self.slot(slot),
            simple: self.rule == Ko::Simple,
            board,
            history,
            scratch: Vec::new(),
        }
    }
}

pub(super) struct KoCheck<'a> {
    index: Ref<'a, Index>,
    slot: usize,
    simple: bool,
    board: &'a GoAlgoState,
    history: &'a History,
    scratch: Vec<u64>,
}

impl KoCheck<'_> {
    fn forbidden(&self, id: &PositionId) -> bool {
        if self.simple {
            Some(*id) == self.history.previous
        } else {
            self.history.seen.contains(id.0)
        }
    }

    pub fn repeats_board(&self, board: &GoAlgoState) -> bool {
        self.index
            .buckets
            .get(&(self.slot, board.occupied()))
            .and_then(|bucket| bucket.get(board.cells()))
            .is_some_and(|id| self.forbidden(id))
    }

    pub fn repeats(&mut self, site: usize, stone: u64, removed: &[crate::Id]) -> bool {
        let occupied = self.board.occupied() + 1 - removed.len();
        let Some(bucket) = self.index.buckets.get(&(self.slot, occupied)) else {
            return false;
        };
        // Reuse a single occupancy buffer for the entire move list. It never
        // becomes a key or a successor state.
        let cells = self.board.cells();
        if self.scratch.is_empty() {
            self.scratch.extend_from_slice(cells);
        }
        self.scratch[site] = stone;
        for &i in removed {
            self.scratch[i.index()] = 0;
        }
        let id = bucket.get(self.scratch.as_slice());
        self.scratch[site] = 0;
        for &i in removed {
            self.scratch[i.index()] = cells[i.index()];
        }
        id.is_some_and(|id| self.forbidden(id))
    }
}
