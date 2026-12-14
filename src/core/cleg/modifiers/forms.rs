//! Refine selected faces, identifying shared sides in canonical edge order.
use super::*;
use Pattern::*;

#[derive(Default)]
struct Seams {
    sides: HashMap<[usize; 2], Vec<usize>>,
    joins: Vec<[usize; 2]>,
}
impl Seams {
    fn side(&mut self, a: usize, b: usize, mut path: Vec<usize>) {
        self.joins.push([a, path[0]]);
        self.joins.push([b, *path.last().unwrap()]);
        if a > b {
            path.reverse()
        }
        let key = [a.min(b), a.max(b)];
        if let Some(existing) = self.sides.get(&key) {
            self.joins
                .extend(existing.iter().zip(path).map(|(&x, y)| [x, y]))
        } else {
            self.sides.insert(key, path);
        }
    }
}

pub fn fill(cx: &mut Context, b: &Board, w: usize, forms: &[Form]) -> Result<Board> {
    if w == 0 {
        return Err("Face width must be positive.".into());
    }
    let mut out = Board::new(b.pos.clone())?;
    out.scale((w - 1).max(1) as f64);
    let mut seams = Seams::default();
    for Form(pattern, sel) in forms {
        for ids in sel.select(cx, b)? {
            cx.spend(w.saturating_mul(w))?;
            let n = w - 1;
            let start = out.len();
            let tri = *pattern == Triangle;
            let idx =
                |i: usize, j: usize| start + if tri { i * (i + 1) / 2 + j } else { i * w + j };
            let corners: Vec<_> = ids.iter().map(|&i| out.pos[i].clone()).collect();
            let interpolate = |i: f64, j: f64| {
                if n == 0 {
                    return b.center(&ids);
                }
                let s = n as f64;
                let weights = if tri {
                    [s - i, i - j, j, 0.]
                } else {
                    [(s - i) * (s - j), (s - i) * j, i * j, i * (s - j)]
                };
                (0..b.dim())
                    .map(|d| {
                        corners
                            .iter()
                            .zip(weights)
                            .map(|(p, a)| p[d] * a)
                            .sum::<f64>()
                            / if tri { s } else { s * s }
                    })
                    .collect()
            };
            for i in 0..w {
                for j in 0..if tri { i + 1 } else { w } {
                    out.push(interpolate(i as f64, j as f64))?;
                }
            }
            let dirs: &[(isize, isize)] = match pattern {
                Triangle => &[(1, 0), (1, 1), (0, 1)],
                Square => &[(1, 0), (0, 1)],
                Knight => &[(1, 2), (2, 1), (2, -1), (1, -2)],
                Bishop => &[(1, 1), (1, -1)],
                Diagonal => &[],
            };
            for i in 0..w {
                for j in 0..if tri { i + 1 } else { w } {
                    for &(di, dj) in dirs {
                        let (r, c) = (i.wrapping_add_signed(di), j.wrapping_add_signed(dj));
                        if r < w && c < w && (!tri || c <= r) {
                            out.link(idx(i, j), idx(r, c))
                        }
                    }
                    if *pattern == Diagonal && i < n && j < n {
                        let center = out.push(interpolate(i as f64 + 0.5, j as f64 + 0.5))?;
                        for k in [idx(i, j), idx(i + 1, j), idx(i, j + 1), idx(i + 1, j + 1)] {
                            out.link(center, k)
                        }
                    }
                }
            }
            let mut side = |a: usize, c: usize, path: &dyn Fn(usize) -> usize| {
                seams.side(ids[a], ids[c], (0..w).map(path).collect())
            };
            if tri {
                side(0, 1, &|k| idx(k, 0));
                side(0, 2, &|k| idx(k, k));
                side(1, 2, &|k| idx(n, k))
            } else {
                side(0, 1, &|k| idx(0, k));
                side(1, 2, &|k| idx(k, n));
                side(2, 3, &|k| idx(n, n - k));
                side(3, 0, &|k| idx(n - k, 0))
            }
        }
    }
    for [i, j] in b.edges() {
        if !seams.sides.contains_key(&[i, j]) {
            out.link(i, j)
        }
    }
    out.quotient(seams.joins)
}
