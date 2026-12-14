use std::collections::{HashMap, HashSet};

// Small relations (for example a single player's two knights) need no heap
// allocations per row. Add indexes only when scanning would get expensive.
const INDEX_AT: usize = 24;
const DENSE_LIMIT: u64 = 1024;
#[derive(Default)]
struct Index {
    first: HashMap<u64, Vec<usize>>,
    unique: HashSet<Box<[u64]>>,
}
impl Index {
    fn add(&mut self, id: usize, row: &[u64]) -> bool {
        if self.unique.contains(row) {
            return false;
        }
        self.unique.insert(row.into());
        self.first.entry(row[0]).or_default().push(id);
        true
    }
}

pub(super) struct Table {
    width: usize,
    data: Vec<u64>,
    index: Option<Box<Index>>,
    // Dense unary facts (e.g. empty cells) map each value to its only row.
    unary: Vec<usize>,
}

impl Table {
    pub fn new(width: usize) -> Self {
        Self {
            width,
            data: vec![],
            index: None,
            unary: vec![],
        }
    }
    pub fn len(&self) -> usize {
        self.data.len() / self.width
    }
    pub fn rows(&self) -> impl Iterator<Item = &[u64]> {
        self.data.chunks_exact(self.width)
    }
    pub fn row(&self, id: usize) -> &[u64] {
        &self.data[id * self.width..(id + 1) * self.width]
    }
    pub fn ids(&self, first: u64) -> Option<&[usize]> {
        if !self.unary.is_empty() {
            return Some(
                match usize::try_from(first).ok().and_then(|i| self.unary.get(i)) {
                    Some(id) if *id != usize::MAX => std::slice::from_ref(id),
                    _ => &[],
                },
            );
        }
        let map = &self.index.as_ref()?.first;
        Some(map.get(&first).map_or(&[], Vec::as_slice))
    }
    pub fn contains(&self, row: &[u64]) -> bool {
        if !self.unary.is_empty() {
            return self.ids(row[0]).is_some_and(|ids| !ids.is_empty());
        }
        match &self.index {
            Some(index) => index.unique.contains(row),
            None => self.rows().any(|r| r == row),
        }
    }
    pub fn insert(&mut self, row: &[u64]) {
        debug_assert_eq!(self.width, row.len());
        let id = self.len();
        if self.width == 1 && self.index.is_none() && row[0] < DENSE_LIMIT {
            let key = row[0] as usize;
            if self.unary.len() <= key {
                self.unary.resize(key + 1, usize::MAX);
            }
            if self.unary[key] == usize::MAX {
                self.unary[key] = id;
                self.data.push(row[0]);
            }
            return;
        }
        if self.index.is_none() && (id == INDEX_AT || self.width == 1) {
            self.unary.clear();
            let mut index = Box::<Index>::default();
            for (i, r) in self.rows().enumerate() {
                index.add(i, r);
            }
            self.index = Some(index);
        }
        if let Some(index) = &mut self.index {
            if !index.add(id, row) {
                return;
            }
        } else if self.contains(row) {
            return;
        }
        self.data.extend_from_slice(row);
    }
    pub fn clear(&mut self) {
        self.data.clear();
        self.index = None;
        self.unary.clear();
    }
}
