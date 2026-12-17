//! Validation groups, never model applicability or game-state keys.
use super::recipes::digest;
use crate::graph::Graph;
use serde_json::json;

pub fn group(board: &Graph) -> String {
    // Cleg and Grid use consecutive IDs along one axis. Recognize both
    // orientations only after checking every edge of the proposed rectangle.
    if let Some([short, long]) = rectangle(board) {
        return format!("rectangle:{short}x{long}");
    }
    // No claim of isomorphism for arbitrary vertex permutations.
    digest(&json!(&board.neighbors))
}

fn rectangle(board: &Graph) -> Option<[usize; 2]> {
    let w = board.adjacent(0).max().unwrap_or(1);
    if !board.len().is_multiple_of(w) {
        return None;
    }
    let h = board.len() / w;
    if board.edges.len() != (h - 1) * w + (w - 1) * h {
        return None;
    }
    for i in 0..board.len() {
        if i % w + 1 < w && !board.adjacent(i).any(|j| j == i + 1) {
            return None;
        }
        if i + w < board.len() && !board.adjacent(i).any(|j| j == i + w) {
            return None;
        }
    }
    Some([w.min(h), w.max(h)])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::graph::{Grid, Layout};

    #[test]
    fn transposes_share_a_group_but_extra_edges_do_not() {
        let grid = Grid {
            width: 7,
            height: 13,
        };
        let transposed = Grid {
            width: 13,
            height: 7,
        };
        let key = group(&grid.graph().unwrap());
        assert_eq!(key, group(&transposed.graph().unwrap()));
        assert_ne!(key, group(&grid.build(Layout::Cylinder).unwrap()));
    }
}
