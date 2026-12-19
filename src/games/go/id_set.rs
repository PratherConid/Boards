//! Persistent bit set for dense, game-local repetition IDs. Each leaf covers
//! 64 IDs. Insertion copies just the path to one leaf, sharing all siblings.
use std::rc::Rc;

#[derive(Clone, Default)]
pub(super) struct IdSet {
    root: Option<Rc<Node>>,
    height: u32,
}

#[derive(Clone)]
enum Node {
    Bits(u64),
    Branch([Option<Rc<Node>>; 2]),
}

impl IdSet {
    pub fn contains(&self, id: u64) -> bool {
        let word = id / 64;
        if word >> self.height != 0 {
            return false;
        }
        let mut node = self.root.as_deref();
        let mut level = self.height;
        while let Some(Node::Branch(children)) = node {
            level -= 1;
            node = children[((word >> level) & 1) as usize].as_deref();
        }
        matches!(node, Some(Node::Bits(bits)) if bits & (1 << (id % 64)) != 0)
    }

    /// Returns true the first time this branch sees the ID.
    pub fn insert(&mut self, id: u64) -> bool {
        if self.contains(id) {
            return false;
        }
        let word = id / 64;
        while word >> self.height != 0 {
            self.root = Some(Rc::new(Node::Branch([self.root.take(), None])));
            self.height += 1;
        }
        let mut link = &mut self.root;
        for level in (0..self.height).rev() {
            let node = link.get_or_insert_with(|| Rc::new(Node::Branch([None, None])));
            let Node::Branch(children) = Rc::make_mut(node) else {
                unreachable!()
            };
            link = &mut children[((word >> level) & 1) as usize];
        }
        let leaf = link.get_or_insert_with(|| Rc::new(Node::Bits(0)));
        let Node::Bits(bits) = Rc::make_mut(leaf) else {
            unreachable!()
        };
        *bits |= 1 << (id % 64);
        true
    }
}
