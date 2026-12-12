//! Determine the incident edges of a vertex figure in arbitrary dimensions.
//! A hull edge is exposed by a supporting plane through just its two endpoints.
use super::*;
const EPS: f64 = 1e-7;

pub fn edges(cx: &mut Context, points: &[Vec<f64>]) -> Result<Vec<[usize; 2]>> {
    let n = points.len();
    let d = points[0].len();
    let mut hull = vec![];
    for i in 0..n {
        // Test whether point i is a convex combination of the other points.
        let mut lp = PhaseOne::new(cx, d + 1, n - 1)?;
        for (k, &rhs) in points[i].iter().enumerate() {
            lp.constraint(k, (0..n).filter(|&j| j != i).map(|j| points[j][k]), rhs);
        }
        lp.constraint(d, std::iter::repeat_n(1., n - 1), 1.);
        if !lp.feasible(cx)? {
            hull.push(i)
        }
    }
    let mut out = vec![];
    for (a, &i) in hull.iter().enumerate() {
        for &j in &hull[a + 1..] {
            // Free plane coefficients are differences of nonnegative variables.
            let mut lp = PhaseOne::new(cx, hull.len() - 1, 2 * d + hull.len() - 2)?;
            let diff = |v: usize| {
                points[v]
                    .iter()
                    .zip(&points[i])
                    .flat_map(|(a, b)| [a - b, b - a])
            };
            lp.constraint(0, diff(j), 0.);
            for (r, &k) in hull.iter().filter(|&&k| k != i && k != j).enumerate() {
                lp.constraint(r + 1, diff(k), -1.);
                lp.table[r + 1][2 * d + r] = -1.;
            }
            if lp.feasible(cx)? {
                out.push([i, j])
            }
        }
    }
    Ok(out)
}

/// Phase one of the simplex algorithm, using an artificial variable per row.
struct PhaseOne {
    table: Vec<Vec<f64>>,
    basis: Vec<usize>,
}
impl PhaseOne {
    fn new(cx: &mut Context, rows: usize, vars: usize) -> Result<Self> {
        let cols = vars + rows + 1;
        cx.spend((rows + 1).saturating_mul(cols).div_ceil(16))?;
        Ok(Self {
            table: vec![vec![0.; cols]; rows + 1],
            basis: (vars..vars + rows).collect(),
        })
    }
    fn constraint(&mut self, row: usize, coefficients: impl Iterator<Item = f64>, rhs: f64) {
        let t = &mut self.table[row];
        for (x, c) in t.iter_mut().zip(coefficients) {
            *x = if rhs < 0. { -c } else { c }
        }
        *t.last_mut().unwrap() = rhs.abs();
        t[self.basis[row]] = 1.;
    }
    fn feasible(mut self, cx: &mut Context) -> Result<bool> {
        let n = self.basis.len();
        let last = self.table[0].len() - 1;
        let (rows, obj) = self.table.split_at_mut(n);
        let obj = &mut obj[0];
        obj[last - n..last].fill(1.);
        for row in rows {
            for (v, x) in obj.iter_mut().zip(row) {
                *v -= *x
            }
        }
        while let Some(col) = self.table[n][..last].iter().position(|&x| x < -EPS) {
            cx.spend((n + 1) * last / 64 + 1)?;
            let mut leave = None;
            let mut best = f64::INFINITY;
            for (i, row) in self.table[..n].iter().enumerate() {
                if row[col] <= EPS {
                    continue;
                }
                let ratio = row[last] / row[col];
                if ratio < best - EPS
                    || ratio < best + EPS
                        && leave.is_none_or(|j: usize| self.basis[i] < self.basis[j])
                {
                    best = ratio;
                    leave = Some(i)
                }
            }
            let r = leave.ok_or("Could not bound the convex hull.")?;
            let pivot = self.table[r][col];
            for x in &mut self.table[r] {
                *x /= pivot
            }
            let source = self.table[r].clone();
            for (i, row) in self.table.iter_mut().enumerate() {
                let f = row[col];
                if i == r || f.abs() < EPS {
                    continue;
                }
                for (v, x) in row.iter_mut().zip(&source) {
                    *v -= f * x
                }
            }
            self.basis[r] = col;
        }
        Ok(self.table[n][last].abs() < EPS)
    }
}
