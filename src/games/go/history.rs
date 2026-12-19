//! An exact repetition index is shared across branches. Each position has
//! its own immutable path of completed plies, including repeated boards.
mod index;
use super::{algo::GoAlgoState, config::Ko, id_set::IdSet};
use index::Index;
use std::{
    cell::{Ref, RefCell},
    rc::Rc,
};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
struct PositionId(u64);

pub(super) struct HistoryManager {
    rule: Ko,
    index: RefCell<Rc<Index>>,
}

struct Ply {
    id: PositionId,
    cells: Rc<[u64]>,
    parent: Option<Rc<Ply>>,
}

impl Drop for Ply {
    fn drop(&mut self) {
        // A streaming replay can own a very long line through its tip alone.
        // Release unshared ancestors iteratively, stopping at the first fork.
        let mut parent = self.parent.take();
        while let Some(mut ply) = parent.and_then(Rc::into_inner) {
            parent = ply.parent.take();
        }
    }
}

/// Superko checks placements. Passes are exempt, so even a forced pass can
/// revisit an ID already in `seen`. Recording it again leaves the set unchanged.
///
/// On an empty line A-B-C-D with situational superko and Black first, play
/// B, D, C, pass, A, D, B, pass. Both passes are forced. Plies 2 and 8 have
/// Black on B, White on D, and Black to move. C is legal after ply 2. After
/// ply 8, playing C would recreate the situation at ply 3. A legal move cache
/// keyed only by the board ID would miss this difference.
#[derive(Clone)]
pub(super) struct History {
    manager: Rc<HistoryManager>,
    tip: Rc<Ply>,
    seen: IdSet,
    pub(super) revisited: bool,
}

impl HistoryManager {
    pub fn new(rule: Ko) -> Rc<Self> {
        Rc::new(Self {
            rule,
            index: RefCell::default(),
        })
    }

    fn slot(&self, slot: usize) -> usize {
        if self.rule == Ko::Situational {
            slot
        } else {
            0
        }
    }

    pub fn start(self: &Rc<Self>, board: &GoAlgoState) -> History {
        self.record(board, 0, None)
    }

    fn record(
        self: &Rc<Self>,
        board: &GoAlgoState,
        slot: usize,
        parent: Option<&History>,
    ) -> History {
        let (id, cells) = Rc::make_mut(&mut self.index.borrow_mut()).record(self.slot(slot), board);
        let mut seen = parent.map(|h| h.seen.clone()).unwrap_or_default();
        // Simple ko also records older positions so evaluators can recognize
        // cycles. Only the immediately preceding position is forbidden.
        let revisited = !seen.insert(id.0);
        History {
            manager: Rc::clone(self),
            tip: Rc::new(Ply {
                id,
                cells,
                parent: parent.map(|h| Rc::clone(&h.tip)),
            }),
            revisited,
            seen,
        }
    }

    pub fn after_rollback<'a>(&self, retained: impl Iterator<Item = &'a History>) {
        let next = retained.map(|h| h.tip.id.0 + 1).max().unwrap_or(0);
        Rc::make_mut(&mut self.index.borrow_mut()).truncate(next);
    }

    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.index.borrow().len()
    }
}

impl History {
    /// Keep the exact path and seen set. Sibling simulations can share the
    /// same interned board without including it in one another's paths.
    pub fn fork(&mut self) {
        let index = self.manager.index.borrow().fork();
        self.manager = Rc::new(HistoryManager {
            rule: self.manager.rule,
            index: RefCell::new(Rc::new(index)),
        });
    }

    pub fn advance(&self, board: &GoAlgoState, slot: usize) -> Self {
        self.manager.record(board, slot, Some(self))
    }

    /// Completed occupancies from this position back to the initial board.
    pub fn boards(&self) -> impl Iterator<Item = &[u64]> {
        std::iter::successors(Some(self.tip.as_ref()), |ply| ply.parent.as_deref())
            .map(|ply| ply.cells.as_ref())
    }

    pub fn check<'a>(&'a self, board: &'a GoAlgoState, slot: usize) -> KoCheck<'a> {
        KoCheck {
            index: Ref::map(self.manager.index.borrow(), |index| index.as_ref()),
            slot: self.manager.slot(slot),
            simple: self.manager.rule == Ko::Simple,
            board,
            history: self,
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

pub(super) enum Repetition {
    New,
    Allowed,
    Forbidden,
}

impl KoCheck<'_> {
    fn repetition(&self, id: Option<&PositionId>) -> Repetition {
        let Some(id) = id.filter(|id| self.history.seen.contains(id.0)) else {
            return Repetition::New;
        };
        if self.simple && Some(*id) != self.history.tip.parent.as_ref().map(|p| p.id) {
            Repetition::Allowed
        } else {
            Repetition::Forbidden
        }
    }

    pub fn repeats_board(&self, board: &GoAlgoState) -> bool {
        let id = self
            .index
            .buckets(self.slot, board.occupied())
            .find_map(|bucket| bucket.get(board.cells()));
        matches!(self.repetition(id), Repetition::Forbidden)
    }

    pub fn classify(&mut self, site: usize, stone: u64, removed: &[crate::Id]) -> Repetition {
        let occupied = self.board.occupied() + 1 - removed.len();
        let mut buckets = self.index.buckets(self.slot, occupied).peekable();
        if buckets.peek().is_none() {
            return Repetition::New;
        }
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
        let id = buckets.find_map(|bucket| bucket.get(self.scratch.as_slice()));
        self.scratch[site] = 0;
        for &i in removed {
            self.scratch[i.index()] = cells[i.index()];
        }
        self.repetition(id)
    }
}
