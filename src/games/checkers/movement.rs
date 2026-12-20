use super::Checkers;
use crate::graph::DIAGONAL;
use std::collections::{BTreeSet, HashMap};

#[derive(Clone, Copy)]
struct Jump {
    to: usize,
    captured: usize,
}
#[derive(Clone)]
pub struct Options {
    pub starts: Vec<crate::Id>,
    pub capture: bool,
    longest: usize,
}
pub struct Trail {
    pub cells: Vec<i8>,
    pub next: Vec<usize>,
    pub targets: Vec<usize>,
}

struct Path<'a> {
    game: &'a Checkers,
    cells: &'a [i8],
    start: usize,
    held: BTreeSet<usize>,
    lengths: HashMap<(usize, Vec<usize>), usize>,
}
impl Path<'_> {
    fn jumps(&self, at: usize) -> Vec<Jump> {
        let piece = self.cells[self.start];
        let international = self.game.international();
        if !international
            && !self.held.is_empty()
            && piece.abs() == 1
            && self.game.king_row(at, piece)
        {
            return vec![];
        }
        let flying = international && piece.abs() == 2;
        let mut jumps = vec![];
        for d in DIAGONAL {
            if !international && piece.abs() == 1 && d.1 != piece as i32 {
                continue;
            }
            let mut target = None;
            let mut cursor = at;
            while let Some(to) = self.game.grid.step(cursor, d) {
                let taken = self.held.contains(&to);
                let other = if to == self.start || (!international && taken) {
                    0
                } else {
                    self.cells[to]
                };
                if other != 0 {
                    if target.is_some() || other * piece > 0 || taken {
                        break;
                    }
                    target = Some(to)
                } else if let Some(captured) = target {
                    jumps.push(Jump { to, captured });
                    if !flying {
                        break;
                    }
                } else if !flying {
                    break;
                }
                cursor = to;
            }
        }
        jumps
    }
    // A capture path is uniquely determined by its origin, current square and captured set.
    fn longest(&mut self, at: usize) -> usize {
        let key = (at, self.held.iter().copied().collect());
        if let Some(&n) = self.lengths.get(&key) {
            return n;
        }
        let mut best = 0;
        for jump in self.jumps(at) {
            self.held.insert(jump.captured);
            best = best.max(1 + self.longest(jump.to));
            self.held.remove(&jump.captured);
        }
        self.lengths.insert(key, best);
        best
    }
    fn legal(&mut self, at: usize, length: usize) -> Vec<Jump> {
        let mut jumps = self.jumps(at);
        if self.game.international() {
            jumps.retain(|j| {
                self.held.insert(j.captured);
                let ok = self.held.len() + self.longest(j.to) == length;
                self.held.remove(&j.captured);
                ok
            })
        }
        jumps
    }
}
impl Checkers {
    fn king_row(&self, i: usize, piece: i8) -> bool {
        i / self.grid.width == if piece > 0 { self.grid.height - 1 } else { 0 }
    }
    fn quiet(&self, cells: &[i8], at: usize) -> Vec<usize> {
        let piece = cells[at];
        let mut moves = vec![];
        for d in DIAGONAL {
            if piece.abs() == 1 && d.1 != piece as i32 {
                continue;
            }
            let mut cursor = at;
            while let Some(j) = self.grid.step(cursor, d).filter(|&i| cells[i] == 0) {
                moves.push(j);
                if !self.international() || piece.abs() == 1 {
                    break;
                }
                cursor = j;
            }
        }
        moves
    }
    fn path<'a>(&'a self, cells: &'a [i8], start: usize) -> Path<'a> {
        Path {
            game: self,
            cells,
            start,
            held: BTreeSet::new(),
            lengths: HashMap::new(),
        }
    }
    pub fn options(&self, cells: &[i8], actor: usize) -> Options {
        let mut longest = 0;
        let mut starts = vec![];
        for (i, &piece) in cells.iter().enumerate() {
            if piece == 0 || usize::from(piece < 0) != actor {
                continue;
            }
            let mut path = self.path(cells, i);
            if path.jumps(i).is_empty() {
                if longest == 0 && !self.quiet(cells, i).is_empty() {
                    starts.push(i.into())
                }
                continue;
            }
            let length = if self.international() {
                path.longest(i)
            } else {
                1
            };
            if length > longest {
                starts.clear();
                longest = length
            }
            if length == longest {
                starts.push(i.into())
            }
        }
        Options {
            starts,
            capture: longest > 0,
            longest,
        }
    }
    pub fn follow(&self, cells: &[i8], opts: &Options, a: &[usize]) -> Option<Trail> {
        let (&from, rest) = a.split_first()?;
        if !opts.starts.contains(&from.into()) || rest.len() > cells.len() / 2 {
            return None;
        }
        let mut at = from;
        let mut trail = Trail {
            cells: cells.to_vec(),
            next: vec![],
            targets: vec![],
        };
        if opts.capture {
            let mut path = self.path(cells, from);
            for &dest in rest {
                let jump = path
                    .legal(at, opts.longest)
                    .into_iter()
                    .find(|j| j.to == dest)?;
                path.held.insert(jump.captured);
                at = dest;
            }
            for jump in path.legal(at, opts.longest) {
                trail.next.push(jump.to);
                trail.targets.push(jump.captured)
            }
            if !self.international() || trail.next.is_empty() {
                for i in path.held {
                    trail.cells[i] = 0
                }
            }
        } else {
            let moves = self.quiet(cells, from);
            match *rest {
                [] => trail.next = moves,
                [dest] if moves.contains(&dest) => at = dest,
                _ => return None,
            }
        }
        trail.cells[from] = 0;
        let piece = cells[from];
        trail.cells[at] = if trail.next.is_empty() && self.king_row(at, piece) {
            piece.signum() * 2
        } else {
            piece
        };
        Some(trail)
    }
}
