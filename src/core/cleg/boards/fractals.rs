use super::*;
use std::f64::consts::TAU;

pub fn flake(cx: &mut Context, name: &str, ns: &[usize]) -> Result<Board> {
    let phi = (1. + 5f64.sqrt()) / 2.;
    let order = ns.last().copied().unwrap_or(1);
    let (base, ratio, center) = match name {
        "dodecaB" | "dodflakeB" => (polytopes::solid(true)?, phi * phi, None),
        "icosaB" | "icoflakeB" => (polytopes::solid(false)?, phi, None),
        "octaflakeB" => (polytopes::orthoplex(cx, 3)?, 1., None),
        "cpentflakeB" | "polyflakeB" | "cpolyflakeB" => {
            let n = if name == "cpentflakeB" { 5 } else { ns[0] };
            let base = polytopes::polygon(cx, "regpolyB", n)?;
            let sum: f64 = (1..=(n - 1) / 4)
                .map(|k| libm::cos(TAU * k as f64 / n as f64))
                .sum();
            let ratio = 1. + 2. * sum;
            let center = match name {
                "cpentflakeB" => Some(-1. / (1. + ratio)),
                "cpolyflakeB" if n > 4 && n % 2 == 0 => Some((ratio - 1.) / (1. + ratio)),
                _ => None,
            };
            (base, ratio, center)
        }
        _ => return Err(format!("Unknown Cleg constructor '{name}'.")),
    };
    repeat(
        cx,
        base,
        order,
        1. / (1. + ratio),
        ratio / (1. + ratio),
        center,
    )
}

/// Copies meet at shared vertices. Keep the first index and the last embedding
/// for each such point, in depth-first order just like the board merge operation.
#[derive(Default)]
struct Assembly {
    board: Board,
    ids: HashMap<Vec<i64>, usize>,
}
impl Assembly {
    fn place(&mut self, base: &Board, scale: f64, offset: &[f64]) -> Result<()> {
        let mut map = vec![];
        for p in &base.pos {
            let point: Vec<_> = p.iter().zip(offset).map(|(x, o)| scale * x + o).collect();
            let key = point.iter().map(|x| (x * 1e7).round() as i64).collect();
            let id = if let Some(&i) = self.ids.get(&key) {
                self.board.pos[i] = point;
                i
            } else {
                let i = self.board.push(point)?;
                self.ids.insert(key, i);
                i
            };
            map.push(id);
        }
        for [i, j] in base.edges() {
            self.board.link(map[i], map[j])
        }
        Ok(())
    }
}
struct Pattern {
    base: Board,
    copies: Vec<(f64, Vec<f64>)>,
}
impl Pattern {
    fn visit(
        &self,
        cx: &mut Context,
        out: &mut Assembly,
        order: usize,
        scale: f64,
        offset: &[f64],
    ) -> Result<()> {
        if order == 1 {
            cx.spend(self.base.len() * offset.len())?;
            return out.place(&self.base, scale, offset);
        }
        for (r, shift) in &self.copies {
            let next: Vec<_> = offset
                .iter()
                .zip(shift)
                .map(|(x, y)| x + scale * y)
                .collect();
            self.visit(cx, out, order - 1, scale * r, &next)?
        }
        Ok(())
    }
    fn build(self, cx: &mut Context, order: usize, growth: f64) -> Result<Board> {
        if order == 0 {
            return Err("Choose a positive fractal order.".into());
        }
        if order == 1 {
            return Ok(self.base);
        }
        // Account for the full traversal before recursing. A single copy
        // only needs repeated rescaling of the same base.
        let depth = u32::try_from(order - 1).map_err(|_| "Cleg exceeded its evaluation budget.")?;
        cx.spend(self.copies.len().saturating_pow(depth))?;
        if let [(r, shift)] = self.copies.as_slice() {
            cx.spend((order - 1).saturating_mul(self.base.dim()))?;
            let mut scale = growth.powi(depth as i32);
            let mut offset = vec![0.; self.base.dim()];
            for _ in 0..depth {
                for (x, y) in offset.iter_mut().zip(shift) {
                    *x += scale * y;
                }
                scale *= r;
            }
            let mut out = Assembly::default();
            out.place(&self.base, scale, &offset)?;
            return Ok(out.board);
        }
        let mut out = Assembly::default();
        self.visit(
            cx,
            &mut out,
            order,
            growth.powi((order - 1) as i32),
            &vec![0.; self.base.dim()],
        )?;
        Ok(out.board)
    }
}
pub fn repeat(
    cx: &mut Context,
    base: Board,
    order: usize,
    r: f64,
    c: f64,
    center: Option<f64>,
) -> Result<Board> {
    let mut copies: Vec<_> = base
        .pos
        .iter()
        .map(|p| (r, p.iter().map(|x| x * c).collect()))
        .collect();
    if let Some(s) = center {
        copies.push((s, vec![0.; base.dim()]))
    }
    Pattern { base, copies }.build(cx, order, 1. / r)
}

pub fn menger(cx: &mut Context, order: usize, d: usize, indicator: &str) -> Result<Board> {
    if d == 0
        || indicator.len().checked_sub(1) != Some(d)
        || indicator.bytes().any(|b| !matches!(b, b'0' | b'1'))
    {
        return Err(
            "Menger needs a positive dimension and a binary indicator of length dimension + 1."
                .into(),
        );
    }
    let corners = 2usize.saturating_pow(d as u32);
    cx.spend(corners.saturating_mul(d))?;
    let mut base = Board::default();
    for i in 0..corners {
        base.push((0..d).rev().map(|k| ((i >> k) & 1) as f64 - 0.5).collect())?;
        for k in 0..d {
            let j = i ^ (1 << k);
            if j < i {
                base.link(i, j)
            }
        }
    }
    let mut copies = vec![];
    if order > 1 {
        let count = 3usize.saturating_pow(d as u32);
        cx.spend(count)?;
        for mut i in 0..count {
            let mut p = vec![0.; d];
            let mut off = 0;
            for x in p.iter_mut().rev() {
                let v = i % 3;
                i /= 3;
                if v != 1 {
                    off += 1
                }
                *x = (v as f64 - 1.) / 3.
            }
            if indicator.as_bytes()[off] == b'1' {
                cx.spend(d)?;
                copies.push((1. / 3., p))
            }
        }
    }
    Pattern { base, copies }.build(cx, order, 3.)
}
