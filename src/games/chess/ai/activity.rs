//! Positional bonuses depend on the original board, never on the camera or the pieces in play.
use super::*;
use crate::graph::{Graph, Grid};

pub(super) struct Activity(Vec<Site>);

struct Site {
    knight: f32,
    pawn: [f32; 2],
}

impl Site {
    fn new(file: f32, rank: f32, progress: [f32; 2]) -> Self {
        Self {
            knight: (file + rank) * 0.28,
            pawn: progress.map(|p| 0.45 * p + 0.35 * rank * file),
        }
    }
}

impl Activity {
    pub fn new(game: &Chess) -> Self {
        match game.geo {
            Geometry::Rectangle(grid) => Self::grid(grid, false),
            Geometry::Cylinder(grid) => Self::grid(grid, true),
            Geometry::Hexagon(_) | Geometry::Graph => Self::graph(&game.info.board),
        }
    }

    pub fn bonus(&self, i: usize, piece: i8) -> f32 {
        match piece.abs() {
            KNIGHT | HORSE => self.0[i].knight,
            BISHOP => self.0[i].knight * 0.5,
            PAWN | SOLDIER => self.0[i].pawn[seat(piece)],
            _ => 0.,
        }
    }

    fn grid(grid: Grid, cylinder: bool) -> Self {
        let center = |x: usize, size: usize| x.min(size - x - 1) as f32 / (size / 2).max(1) as f32;
        let sites = (0..grid.len()).map(|i| {
            let (x, y) = (i % grid.width, i / grid.width);
            let file = if cylinder { 0.5 } else { center(x, grid.width) };
            let progress = [y, grid.height - 1 - y].map(|n| n as f32 / grid.height as f32);
            Site::new(file, center(y, grid.height), progress)
        });
        Self(sites.collect())
    }

    fn graph(board: &Graph) -> Self {
        let (low, high) = geometry::rank_bounds(board);
        let sites = centrality(board)
            .into_iter()
            .enumerate()
            .map(|(i, center)| {
                let y = geometry::rank(board, i);
                // Without independent file and rank axes, use the same graph
                // centrality for both terms. Pawn direction still follows x1.
                Site::new(center, center, progress(y, low, high))
            });
        Self(sites.collect())
    }
}

fn progress(y: f64, low: f64, high: f64) -> [f32; 2] {
    if low == high {
        return [0.; 2];
    }
    // Two finite coordinates of opposite sign can overflow on subtraction.
    let span = high - low;
    if span.is_infinite() {
        return progress(y / 2., low / 2., high / 2.);
    }
    [(y - low) / span, (high - y) / span].map(|p| p as f32)
}

/// Within each connected component, shortest mean distance scores 1 and
/// longest scores 0. Equal distances give no preference, including isolates.
fn centrality(board: &Graph) -> Vec<f32> {
    let mut scores = vec![0.; board.len()];
    let mut totals = vec![0.; board.len()];
    let mut distance = vec![usize::MAX; board.len()];
    let mut queue = Vec::new();
    for start in 0..board.len() {
        if totals[start] != 0. || board.neighbors[start].is_empty() {
            continue;
        }
        // The first traversal also enumerates the entire component. Sums
        // and means give the same normalization within it.
        let first = distance_sum(board, start, &mut distance, &mut queue);
        totals[start] = first;
        let component = queue.clone();
        let (mut min, mut max) = (first, first);
        for &i in &component[1..] {
            let sum = distance_sum(board, i, &mut distance, &mut queue);
            totals[i] = sum;
            min = min.min(sum);
            max = max.max(sum);
        }
        if min < max {
            for i in component {
                scores[i] = ((max - totals[i]) / (max - min)) as f32;
            }
        }
    }
    scores
}

fn distance_sum(
    board: &Graph,
    start: usize,
    distance: &mut [usize],
    queue: &mut Vec<usize>,
) -> f64 {
    queue.clear();
    queue.push(start);
    distance[start] = 0;
    let mut sum = 0.;
    let mut head = 0;
    while head < queue.len() {
        let i = queue[head];
        head += 1;
        for j in board.adjacent(i) {
            if distance[j] == usize::MAX {
                distance[j] = distance[i] + 1;
                sum += distance[j] as f64;
                queue.push(j);
            }
        }
    }
    for &i in queue.iter() {
        distance[i] = usize::MAX;
    }
    sum
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::graph::Vertex;

    #[test]
    fn graph_activity_uses_links_for_centrality_and_embedding_for_advancement() {
        // The most central vertex of the path has an extreme x0 coordinate.
        // A separate cycle and an isolated vertex have no preferred center.
        let vertices = (0..9)
            .map(|i| Vertex {
                label: i.to_string(),
                position: vec![if i == 2 { 100. } else { 0. }, i as f64 - 3., 2.],
            })
            .collect();
        let graph = Graph::new(
            vertices,
            vec![[0, 1], [1, 2], [2, 3], [3, 4], [5, 6], [6, 7], [7, 5]],
        )
        .unwrap();
        assert_eq!(centrality(&graph), [0., 0.75, 1., 0.75, 0., 0., 0., 0., 0.]);
        let table = Activity::graph(&graph);
        assert_eq!(table.bonus(2, KNIGHT), 0.56);
        assert_eq!(table.bonus(2, -BISHOP), 0.28);
        assert_eq!(table.bonus(2, PAWN), 0.35 + 0.45 * 0.25);
        assert_eq!(table.bonus(2, -SOLDIER), 0.35 + 0.45 * 0.75);
        assert_eq!(progress(0., 0., 0.), [0.; 2]);
    }

    #[test]
    fn tiled_activity_respects_grid_wrapping_and_hex_symmetry() {
        let square = Activity::grid(Grid::square(8), false);
        assert!((square.bonus(27, KNIGHT) - 0.42).abs() < f32::EPSILON);
        assert_eq!(square.bonus(28, PAWN), square.bonus(36, -PAWN));
        let cylinder = Activity::grid(Grid::square(8), true);
        assert_eq!(cylinder.bonus(24, KNIGHT), cylinder.bonus(27, KNIGHT));
        let hex = Chess::new(json!({"variant":"hexagonal","size":6})).unwrap();
        let table = Activity::new(&hex);
        let center = hex.info.board.len() / 2;
        assert!(table.bonus(center, HORSE) > table.bonus(0, HORSE));
        assert_eq!(table.bonus(center, PAWN), table.bonus(center, -PAWN));
    }
}
