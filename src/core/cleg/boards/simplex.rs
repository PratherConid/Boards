use super::*;

fn corners(cx: &mut Context, dim: usize) -> Result<Vec<Vec<f64>>> {
    if dim == 0 {
        return Err("The dimension must be positive.".into());
    }
    cx.spend(dim.saturating_mul(dim))?;
    let mut pts = vec![vec![-0.5], vec![0.5]];
    for k in 2..=dim {
        let h = ((k + 1) as f64 / (2 * k) as f64).sqrt();
        let shift = h / (k + 1) as f64;
        for p in &mut pts {
            p.push(-shift)
        }
        let mut p = vec![0.; k];
        p[k - 1] = h - shift;
        pts.push(p)
    }
    Ok(pts)
}

// Enumerate weak compositions in lexicographic order without recursion.
fn barycentric(cx: &mut Context, d: usize, total: usize, mesh: usize) -> Result<Vec<Vec<usize>>> {
    let mut out = vec![];
    let mut p = vec![0; d + 1];
    p[d] = total;
    loop {
        cx.spend(d + 1)?;
        if p.iter().filter(|&&n| n != 0).count() <= mesh.saturating_add(1) {
            check_size(out.len() + 1)?;
            out.push(p.clone())
        }
        let Some(k) = p.iter().rposition(|&v| v != 0) else {
            break;
        };
        if k == 0 {
            break;
        }
        let tail = p[k] - 1;
        p[k] = 0;
        p[k - 1] += 1;
        p[d] = tail;
    }
    Ok(out)
}

pub fn mesh(cx: &mut Context, mesh: usize, d: usize, w: usize, diamond: bool) -> Result<Board> {
    if w == 0 {
        return Err("The simplex width must be positive.".into());
    }
    let corners = corners(cx, d)?;
    let coords = barycentric(cx, d, w - 1, mesh)?;
    let mut ids = HashMap::new();
    let mut b = Board::default();
    for c in &coords {
        let mut p = vec![0.; d];
        for (i, &x) in c.iter().enumerate() {
            if x > 0 {
                for (v, y) in p.iter_mut().zip(&corners[i]) {
                    *v += x as f64 * y
                }
            }
        }
        ids.insert(c.clone(), b.push(p)?);
    }
    if diamond {
        if w > 1 {
            for mut c in barycentric(cx, d, w - 2, d)? {
                let mut neighbors = vec![];
                for k in 0..=d {
                    c[k] += 1;
                    neighbors.push(ids[&c]);
                    c[k] -= 1
                }
                let hub = b.push(b.center(&neighbors))?;
                for i in neighbors {
                    b.link(hub, i)
                }
            }
        }
        b.scale((8f64 / 3.).sqrt())
    } else {
        for (v, mut c) in coords.into_iter().enumerate() {
            let count = c.iter().filter(|&&x| x > 0).count();
            for i in 0..=d {
                if c[i] == 0 {
                    continue;
                }
                cx.spend(d + 1)?;
                c[i] -= 1;
                for j in 0..=d {
                    if j == i || c[j] == 0 && count > mesh {
                        continue;
                    }
                    c[j] += 1;
                    if let Some(&u) = ids.get(&c) {
                        b.link(v, u)
                    }
                    c[j] -= 1
                }
                c[i] += 1;
            }
        }
    }
    Ok(b)
}

pub fn sierpinski(cx: &mut Context, d: usize, order: usize) -> Result<Board> {
    let mut b = Board::new(corners(cx, d)?)?;
    cx.spend(d * d)?;
    for i in 0..=d {
        for j in 0..i {
            b.link(i, j)
        }
    }
    fractals::repeat(cx, b, order, 0.5, 0.5, None)
}
