//! Build the opening from the embedding, before evaluating any moves.
use super::{
    geometry::{rank, river},
    ranks::back_ranks,
    *,
};

const ROW: [i8; 9] = [
    CHARIOT, HORSE, ELEPHANT, ADVISOR, GENERAL, ADVISOR, ELEPHANT, HORSE, CHARIOT,
];
const MIDDLE: usize = ROW.len() / 2;

/// Prefer the greatest rank gain. Break ties in favor of the same file,
/// then use vertex order from the moving side's end.
fn forward(graph: &Graph, from: usize, side: i8) -> Option<usize> {
    let gain = |to| (rank(graph, to) - rank(graph, from)) * f64::from(side);
    let aligned = |to: usize| graph.vertices[to].position[0] == graph.vertices[from].position[0];
    graph
        .adjacent(from)
        .filter(|&to| gain(to) > 0.)
        .max_by(|&a, &b| {
            gain(a)
                .total_cmp(&gain(b))
                .then_with(|| aligned(a).cmp(&aligned(b)))
                .then_with(|| if side > 0 { b.cmp(&a) } else { a.cmp(&b) })
        })
}

impl Opening {
    pub(super) fn xiangqi(graph: &Graph) -> Result<Self> {
        let ranks = back_ranks::<9>(graph)?;
        let mut cells = vec![0; graph.len()];
        for side in [1, -1] {
            for (&site, piece) in ranks[seat(side)].iter().zip(ROW) {
                // Place Advisors once we know which sites lie on palace diagonals.
                if piece != ADVISOR {
                    cells[site] = side * piece;
                }
            }
        }
        Ok(Self::from_cells(1, cells, Source::Xiangqi(ranks)))
    }

    /// A custom position uses the same nominal home sites, even if a General
    /// has already moved. Explicit centers are handled by the setup reader.
    pub(in crate::chess) fn default_palaces(&self, graph: &Graph) -> Result<Option<[usize; 2]>> {
        let ranks = match &self.source {
            Source::Xiangqi(ranks) => *ranks,
            _ => match back_ranks::<9>(graph) {
                Ok(ranks) => ranks,
                Err(_) => return Ok(None),
            },
        };
        let mut centers = [0; 2];
        for side in [1, -1] {
            let general = ranks[seat(side)][MIDDLE];
            let Some(center) = forward(graph, general, side) else {
                if matches!(self.source, Source::Xiangqi(_)) {
                    return Err(format!(
                        "The General at {} needs a forward edge for its palace.",
                        graph.name(general)
                    ));
                }
                return Ok(None);
            };
            centers[seat(side)] = center;
        }
        Ok(Some(centers))
    }

    /// Place corresponding pieces together. A small or lopsided home half
    /// can reduce both armies without giving either side extra material.
    pub(in crate::chess) fn finish_xiangqi(
        &mut self,
        graph: &Graph,
        centers: [usize; 2],
        diagonals: &[Vec<usize>; 2],
    ) {
        let Source::Xiangqi(ranks) = &self.source else {
            return;
        };
        let cells = &mut self.board.cells;
        let middle = river(graph);
        for (piece, steps, files) in [
            (ADVISOR, 0, &[3, 5][..]),
            (CANNON, 2, &[1, 7][..]),
            (SOLDIER, 3, &[0, 2, 4, 6, 8][..]),
        ] {
            for &file in files {
                let pair = [1, -1].map(|side| {
                    let index = seat(side);
                    let mut target =
                        ranks[index][if side > 0 { file } else { ROW.len() - 1 - file }];
                    if piece == ADVISOR {
                        // A back rank may spill over several rows. Prefer a
                        // free corner, using the center as a last resort.
                        let legal = &diagonals[index];
                        let corner = legal
                            .iter()
                            .copied()
                            .filter(|&id| !centers.contains(&id) && cells[id] == 0);
                        let center = centers[index];
                        return nearest(graph, target, side, corner).or_else(|| {
                            (cells[center] == 0 && legal.contains(&center)).then_some(center)
                        });
                    }
                    for _ in 0..steps {
                        let Some(next) = forward(graph, target, side) else {
                            break;
                        };
                        target = next;
                    }
                    let available = |i: usize| {
                        cells[i] == 0
                            && !centers.contains(&i)
                            && (rank(graph, i) - middle) * f64::from(side) < 0.
                    };
                    if available(target) {
                        Some(target)
                    } else {
                        nearest(
                            graph,
                            target,
                            side,
                            (0..graph.len()).filter(|&i| available(i)),
                        )
                    }
                });
                if let [Some(a), Some(b)] = pair {
                    if a != b {
                        cells[a] = piece;
                        cells[b] = -piece;
                    }
                }
            }
        }
    }
}

fn nearest(
    graph: &Graph,
    from: usize,
    side: i8,
    sites: impl Iterator<Item = usize>,
) -> Option<usize> {
    let distance = |to: usize| -> f64 {
        graph.vertices[from]
            .position
            .iter()
            .zip(&graph.vertices[to].position)
            .map(|(a, b)| (a - b).powi(2))
            .sum()
    };
    sites.min_by(|&a, &b| {
        distance(a)
            .total_cmp(&distance(b))
            .then_with(|| if side > 0 { a.cmp(&b) } else { b.cmp(&a) })
    })
}
