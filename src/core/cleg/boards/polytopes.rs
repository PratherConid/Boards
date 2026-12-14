use super::*;
use libm::{cos, sin};
use std::f64::consts::{FRAC_1_SQRT_2, PI, TAU};

pub fn polygon(cx: &mut Context, name: &str, n: usize) -> Result<Board> {
    let star = name == "starB";
    let prism = name == "apB";
    if n < if star { 1 } else { 3 } {
        return Err("Invalid polygon or star size.".into());
    }
    cx.spend(n)?;
    let mut b = Board::default();
    let r = if star {
        1.
    } else {
        1. / (2. * sin(PI / n as f64))
    };
    let z = 0.5 * (1. - 4. * r * r * sin(PI / (2 * n) as f64).powi(2)).sqrt();
    if star {
        b.push(vec![0., 0.])?;
    }
    for ring in 0..=usize::from(prism) {
        for i in 0..n {
            let a = TAU * i as f64 / n as f64 + ring as f64 * PI / n as f64;
            let mut p = vec![r * cos(a), r * sin(a)];
            if prism {
                p.push(if ring == 0 { z } else { -z })
            }
            b.push(p)?;
        }
    }
    for i in 0..n {
        if star {
            b.link(0, i + 1);
            continue;
        }
        let j = (i + 1) % n;
        b.link(i, j);
        if prism {
            b.link(n + i, n + j);
            b.link(i, n + i);
            b.link(j, n + i)
        }
    }
    Ok(b)
}

pub fn orthoplex(cx: &mut Context, n: usize) -> Result<Board> {
    cx.spend(n.saturating_mul(n).saturating_mul(4))?;
    let mut b = Board::default();
    for axis in 0..n {
        for sign in [1., -1.] {
            let mut p = vec![0.; n];
            p[axis] = sign * FRAC_1_SQRT_2;
            let i = b.push(p)?;
            for j in 0..2 * axis {
                b.link(i, j)
            }
        }
    }
    Ok(b)
}
pub fn unit_edges(pos: Vec<Vec<f64>>) -> Result<Board> {
    let mut b = Board::new(pos)?;
    for i in 0..b.len() {
        for j in 0..i {
            if (distance2(&b.pos[i], &b.pos[j]) - 1.).abs() < 1e-6 {
                b.link(i, j)
            }
        }
    }
    Ok(b)
}

pub fn solid(dodeca: bool) -> Result<Board> {
    let phi = (1. + 5f64.sqrt()) / 2.;
    let mut pos = vec![];
    let signs = [1., -1.];
    let scale = if dodeca { phi / 2. } else { 0.5 };
    if dodeca {
        for a in signs {
            for b in signs {
                for c in signs {
                    pos.push(vec![a * scale, b * scale, c * scale])
                }
            }
        }
    }
    for group in 0..3 {
        for a in signs {
            for b in signs {
                let x = if dodeca { a / phi * scale } else { a * scale };
                let y = b * phi * scale;
                pos.push(match group {
                    0 => vec![0., x, y],
                    1 => vec![x, y, 0.],
                    _ if dodeca => vec![a * phi * scale, 0., b / phi * scale],
                    _ => vec![y, 0., x],
                })
            }
        }
    }
    unit_edges(pos)
}

pub fn cell(name: &str) -> Result<Board> {
    let mut pos = vec![];
    if name == "reg24CellB" {
        for i in 0..4 {
            for j in i + 1..4 {
                for a in [1., -1.] {
                    for b in [1., -1.] {
                        let mut p = vec![0.; 4];
                        p[i] = a * FRAC_1_SQRT_2;
                        p[j] = b * FRAC_1_SQRT_2;
                        pos.push(p)
                    }
                }
            }
        }
    } else {
        let s = 5f64.sqrt();
        let p = (1. + s) / 2.;
        let q = 1. / p;
        let t = 1. / (p * p);
        let (groups, scale) = if name == "reg120CellB" {
            (
                vec![
                    ([0., 0., 2., 2.], false),
                    ([p, p, p, t], false),
                    ([1., 1., 1., s], false),
                    ([q, q, q, p * p], false),
                    ([0., q, p, s], true),
                    ([0., t, 1., p * p], true),
                    ([q, 1., p, 2.], true),
                ],
                1. / (3. - s),
            )
        } else {
            (
                vec![
                    ([0., 0., 0., 2.], false),
                    ([1.; 4], false),
                    ([p, 1., q, 0.], true),
                ],
                p / 2.,
            )
        };
        let mut seen = HashSet::new();
        for (values, even) in groups {
            for a in 0..4 {
                for b in 0..4 {
                    if a == b {
                        continue;
                    }
                    for c in 0..4 {
                        if a == c || b == c {
                            continue;
                        }
                        let order = [a, b, c, 6 - a - b - c];
                        let inversions: usize = order
                            .iter()
                            .enumerate()
                            .map(|(i, x)| order[..i].iter().filter(|y| *y > x).count())
                            .sum();
                        if even && !inversions.is_multiple_of(2) {
                            continue;
                        }
                        let raw = order.map(|i| values[i] * scale);
                        for mask in 0..1 << raw.iter().filter(|&&x| x != 0.).count() {
                            let mut bits = mask;
                            let point = raw.map(|x| {
                                if x == 0. {
                                    return 0.;
                                }
                                let sign = bits & 1;
                                bits >>= 1;
                                if sign == 1 {
                                    -x
                                } else {
                                    x
                                }
                            });
                            if seen.insert(point.map(f64::to_bits)) {
                                pos.push(point.to_vec())
                            }
                        }
                    }
                }
            }
        }
    }
    unit_edges(pos)
}
