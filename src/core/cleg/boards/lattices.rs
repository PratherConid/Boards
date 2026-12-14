use super::*;
use std::f64::consts::SQRT_2;

pub fn triangle(cx: &mut Context, w: usize) -> Result<Board> {
    cx.spend(w.saturating_mul(w.saturating_add(1)) / 2)?;
    let mut b = Board::default();
    for i in 0..w {
        for j in 0..=i {
            let v = b.push(vec![
                j as f64 - i as f64 / 2.,
                3f64.sqrt() / 2. * (i as f64 - 2. * (w - 1) as f64 / 3.),
            ])?;
            if j > 0 {
                b.link(v, v - 1);
                b.link(v, v - i - 1)
            }
            if j < i {
                b.link(v, v - i)
            }
        }
    }
    Ok(b)
}

const DIRS: [(i32, i32); 6] = [(1, 0), (1, -1), (0, -1), (-1, 0), (-1, 1), (0, 1)];
pub fn hex(cx: &mut Context, name: &str, d: usize) -> Result<Board> {
    cx.spend(
        d.saturating_mul(d.saturating_add(1))
            .saturating_mul(3)
            .saturating_add(1),
    )?;
    let d = d as i32;
    let mut ids = HashMap::new();
    let mut b = Board::default();
    let mut add = |q: i32, r: i32| -> Result<()> {
        if let std::collections::hash_map::Entry::Vacant(entry) = ids.entry((q, r)) {
            let i = b.push(vec![q as f64 + r as f64 / 2., r as f64 * 3f64.sqrt() / 2.])?;
            entry.insert(i);
            for (x, y) in DIRS {
                if let Some(&j) = ids.get(&(q + x, r + y)) {
                    b.link(i, j)
                }
            }
        }
        Ok(())
    };
    for a in -d..=d {
        for c in (-d).max(-d - a)..=d.min(d - a) {
            if name == "trihexB" {
                add(a, c)?
            } else {
                let (q, r) = if name == "hexB" {
                    (a + 2 * c, a - c)
                } else {
                    (2 * a, 2 * c)
                };
                for (x, y) in DIRS {
                    add(q + x, r + y)?
                }
            }
        }
    }
    Ok(b)
}

pub fn squares(cx: &mut Context, name: &str, w: usize, h: usize, g: usize) -> Result<Board> {
    cx.lattice(&[w, h, g, g])?;
    let snub = name == "snubsqB";
    let glue = name == "gtsqB";
    let spacing = if snub {
        (1. + 3f64.sqrt()) / 2.
    } else {
        (g - 1) as f64 * SQRT_2 + if glue { 0. } else { 1. }
    };
    let mut b = Board::default();
    let mut pairs = vec![];
    let center = |i: usize, n: usize| i as f64 - (n - 1) as f64 / 2.;
    for y in 0..h {
        for x in 0..w {
            let even = (x + y) % 2 == 0;
            let (cos, sin) = if snub {
                (3f64.sqrt() / 2., if even { -0.5 } else { 0.5 })
            } else {
                (SQRT_2 / 2., SQRT_2 / 2.)
            };
            let start = b.len();
            for r in 0..g {
                for c in 0..g {
                    let (u, v) = (center(c, g), center(r, g));
                    let i = b.push(vec![
                        center(x, w) * spacing + cos * u - sin * v,
                        center(y, h) * spacing + sin * u + cos * v,
                    ])?;
                    if r > 0 {
                        b.link(i, i - g)
                    }
                    if c > 0 {
                        b.link(i, i - 1)
                    }
                }
            }
            // Join with the previous block on each axis.
            if x > 0 {
                let prev = start - g * g;
                if snub {
                    let s = if even { 0 } else { 2 };
                    pairs.push([prev + 1 + s, start + s]);
                    b.link(prev + 3 - s, start + 2 - s)
                } else {
                    let a = prev + g - 1;
                    let j = start + g * (g - 1);
                    if glue {
                        pairs.push([a, j])
                    } else {
                        b.link(a, j)
                    }
                }
            }
            if y > 0 {
                let prev = start - w * g * g;
                if snub {
                    let s = usize::from(even);
                    pairs.push([prev + 2 + s, start + s]);
                    b.link(prev + 3 - s, start + 1 - s)
                } else if glue {
                    pairs.push([prev + g * g - 1, start])
                } else {
                    b.link(prev + g * g - 1, start)
                }
            }
        }
    }
    if pairs.is_empty() {
        Ok(b)
    } else {
        b.quotient(pairs)
    }
}
