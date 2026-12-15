//! Pick the same centered bands for every army, regardless of board topology.
use super::{geometry::rank, Graph, Result};

/// Each side takes the first N sites including rank ties, then the middle
/// N within that band. Return both arrays in ascending order so a Western
/// king and queen keep their files. Black takes an odd spare at the low end.
pub(super) fn back_ranks<const N: usize>(graph: &Graph) -> Result<[[usize; N]; 2]> {
    let n = graph.len();
    if n < 2 * N {
        return Err(format!(
            "The opening needs at least {} vertices for the two back ranks. This board has {n}. Choose Custom or a larger board.",
            2 * N
        ));
    }
    // The full position breaks x1 ties using (x0, x2, ...). Stable sorting
    // retains vertex order for coincident points.
    let key = |i: usize| (rank(graph, i), &graph.vertices[i].position);
    let mut ranked: Vec<_> = (0..n).collect();
    ranked.sort_by(|&a, &b| key(a).partial_cmp(&key(b)).unwrap());
    let low = rank(graph, ranked[N - 1]);
    let high = rank(graph, ranked[n - N]);
    let white_end = ranked.partition_point(|&i| rank(graph, i) <= low);
    let black_start = ranked.partition_point(|&i| rank(graph, i) < high);
    let white = (white_end - N) / 2;
    let black = n - N - (n - black_start - N) / 2;
    if white + N > black {
        return Err("The two starting armies overlap. Choose Custom or a different board.".into());
    }
    Ok([white, black].map(|start| std::array::from_fn(|i| ranked[start + i])))
}
