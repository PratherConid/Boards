//! Intern exact repetition keys. Batch-local writes never change the recorded
//! index. An ID is meaningful only within the index and its immutable ancestors.
use super::{GoAlgoState, PositionId};
use std::{collections::BTreeMap, rc::Rc};

// Slot and occupied count cheaply rule out most lookups. Within a bucket
// equality includes every vertex and its full color number.
type Bucket = BTreeMap<Rc<[u64]>, PositionId>;

#[derive(Clone, Default)]
pub(super) struct Index {
    base: Option<Rc<Index>>,
    buckets: BTreeMap<(usize, usize), Bucket>,
    next: u64,
}

impl Index {
    pub fn fork(self: &Rc<Self>) -> Self {
        Self {
            base: Some(Rc::clone(self)),
            buckets: BTreeMap::new(),
            next: self.next,
        }
    }

    pub fn buckets(&self, slot: usize, occupied: usize) -> impl Iterator<Item = &Bucket> {
        std::iter::successors(Some(self), |index| index.base.as_deref())
            .filter_map(move |index| index.buckets.get(&(slot, occupied)))
    }

    pub fn record(&mut self, slot: usize, board: &GoAlgoState) -> (PositionId, Rc<[u64]>) {
        let occupied = board.occupied();
        if let Some((cells, &id)) = self.base.as_deref().and_then(|base| {
            base.buckets(slot, occupied)
                .find_map(|bucket| bucket.get_key_value(board.cells()))
        }) {
            return (id, Rc::clone(cells));
        }
        // One lookup in the writable bucket. Use its canonical key for
        // the ply as well, even if this board came from a different line.
        let bucket = self.buckets.entry((slot, occupied)).or_default();
        let entry = bucket.entry(board.shared_cells());
        let cells = Rc::clone(entry.key());
        let id = *entry.or_insert_with(|| {
            let id = PositionId(self.next);
            self.next += 1;
            id
        });
        (id, cells)
    }

    // Only the recorded store rolls back, and only by dropping a suffix.
    pub fn truncate(&mut self, next: u64) {
        debug_assert!(self.base.is_none());
        self.buckets.retain(|_, bucket| {
            bucket.retain(|_, id| id.0 < next);
            !bucket.is_empty()
        });
        self.next = next;
    }

    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.buckets.values().map(BTreeMap::len).sum()
    }
}
