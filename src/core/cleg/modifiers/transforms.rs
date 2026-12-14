use super::*;

fn interpolate(a: &[f64], b: &[f64], t: f64) -> Vec<f64> {
    a.iter().zip(b).map(|(x, y)| x + (y - x) * t).collect()
}
pub fn split(b: &Board, n: usize) -> Result<Board> {
    if n == 0 {
        return Err("Edge split count must be positive.".into());
    }
    limits::check_size(
        b.len()
            .saturating_add(b.edges().count().saturating_mul(n - 1)),
    )?;
    let mut out = Board::new(b.pos.clone())?;
    out.scale(n as f64);
    for [a, j] in b.edges() {
        let mut prev = a;
        for k in 1..n {
            let v = out.push(interpolate(&out.pos[a], &out.pos[j], k as f64 / n as f64))?;
            out.link(prev, v);
            prev = v
        }
        out.link(prev, j)
    }
    Ok(out)
}

pub fn cut(cx: &mut Context, b: &Board, truncate: bool) -> Result<Board> {
    let mut out = Board::default();
    let mut portion = vec![0.5; b.len()];
    let mut max = f64::NEG_INFINITY;
    let mut rings = vec![];
    for (v, row) in b.adj.iter().enumerate() {
        if row.len() < 2 {
            continue;
        }
        let mut shortest = f64::INFINITY;
        let mut vectors = vec![];
        let mut dirs = vec![];
        for &j in row {
            let d: Vec<_> = b.pos[j].iter().zip(&b.pos[v]).map(|(x, y)| x - y).collect();
            let length = d.iter().map(|x| x * x).sum::<f64>().sqrt();
            if length == 0. {
                return Err("A vertex figure needs nonzero edge lengths.".into());
            }
            shortest = shortest.min(length);
            dirs.push(d.iter().map(|x| x / length).collect());
            vectors.push(d)
        }
        let pairs = hull::edges(cx, &dirs)?;
        if !pairs.is_empty() {
            let chord = pairs
                .iter()
                .map(|&[i, j]| distance2(&vectors[i], &vectors[j]).sqrt())
                .fold(f64::INFINITY, f64::min);
            portion[v] = shortest / (2. * shortest + chord)
        }
        max = max.max(portion[v]);
        rings.push((v, pairs));
    }
    let mut incident = vec![vec![]; b.len()];
    for [i, j] in b.edges() {
        let (a, c) = (&b.pos[i], &b.pos[j]);
        if truncate {
            let x = out.push(interpolate(a, c, portion[i]))?;
            let y = out.push(interpolate(c, a, portion[j]))?;
            out.link(x, y);
            incident[i].push(x);
            incident[j].push(y)
        } else {
            let mid = out.push(a.iter().zip(c).map(|(x, y)| x + y).collect())?;
            incident[i].push(mid);
            incident[j].push(mid)
        }
    }
    for (v, pairs) in rings {
        for [a, c] in pairs {
            out.link(incident[v][a], incident[v][c])
        }
    }
    if truncate {
        out.scale(1. / (1. - 2. * max))
    }
    Ok(out)
}
