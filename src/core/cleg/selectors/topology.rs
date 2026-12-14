use super::*;
use std::collections::BTreeMap;

pub fn enumerate(cx: &mut Context, b: &Board, k: Kind) -> Result<Items> {
    Ok(match k {
        Node => (0..b.len()).map(|i| vec![i]).collect(),
        Edge => b.edges().map(|e| e.to_vec()).collect(),
        Quad => quads(cx, b)?,
        Simp(n) => {
            let mut out = vec![];
            if n < b.len() {
                for i in 0..b.len() {
                    let candidates = b.adj[i].range(i + 1..).copied().collect::<Vec<_>>();
                    cliques(cx, b, n + 1, &mut vec![i], &candidates, &mut out)?
                }
            }
            out
        }
    })
}
fn cliques(
    cx: &mut Context,
    b: &Board,
    size: usize,
    current: &mut Vec<usize>,
    candidates: &[usize],
    out: &mut Items,
) -> Result<()> {
    if current.len() == size {
        out.push(current.clone());
        return Ok(());
    }
    if current.len() + candidates.len() < size {
        return Ok(());
    }
    cx.spend(candidates.len().saturating_mul(candidates.len()))?;
    for (i, &v) in candidates.iter().enumerate() {
        let next: Vec<_> = candidates[i + 1..]
            .iter()
            .copied()
            .filter(|x| b.adj[v].contains(x))
            .collect();
        current.push(v);
        cliques(cx, b, size, current, &next, out)?;
        current.pop();
    }
    Ok(())
}
// Enumerate chordless four-cycles once, starting from their least vertex.
fn quads(cx: &mut Context, b: &Board) -> Result<Items> {
    let mut out = vec![];
    for (p, neighbors) in b.adj.iter().enumerate() {
        let mut paths: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
        for &r in neighbors.range(p + 1..) {
            cx.spend(b.adj[r].len())?;
            for &q in b.adj[r].range(p + 1..) {
                if !neighbors.contains(&q) {
                    paths.entry(q).or_default().push(r)
                }
            }
        }
        for (q, common) in paths {
            cx.spend(common.len().saturating_mul(common.len() - 1) / 2)?;
            for (i, &r) in common.iter().enumerate() {
                for &s in &common[i + 1..] {
                    if !b.adj[r].contains(&s) {
                        out.push(vec![p, r, q, s])
                    }
                }
            }
        }
    }
    Ok(out)
}
pub fn expand(
    cx: &mut Context,
    b: &Board,
    k: Kind,
    mut items: Items,
    steps: usize,
) -> Result<Items> {
    let mut seen = HashSet::new();
    let mut frontier: Vec<_> = items
        .iter()
        .flatten()
        .copied()
        .filter(|&i| seen.insert(i))
        .collect();
    let mut edges: HashSet<_> = items.iter().cloned().collect();
    for _ in 0..steps {
        if frontier.is_empty() {
            break;
        }
        for i in std::mem::take(&mut frontier) {
            cx.spend(b.adj[i].len())?;
            for &j in &b.adj[i] {
                if k == Edge {
                    let e = vec![i.min(j), i.max(j)];
                    if edges.insert(e.clone()) {
                        items.push(e)
                    }
                }
                if seen.insert(j) {
                    frontier.push(j);
                    if k == Node {
                        items.push(vec![j])
                    }
                }
            }
        }
    }
    Ok(items)
}
