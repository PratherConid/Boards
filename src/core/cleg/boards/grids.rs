use super::*;

fn point(mut i: usize, dims: &[usize]) -> Vec<usize> {
    dims.iter()
        .map(|&d| {
            let c = i % d;
            i /= d;
            c
        })
        .collect()
}
pub fn cuboid(cx: &mut Context, mesh: usize, dims: &[usize]) -> Result<Board> {
    let n = cx.lattice(dims)?;
    let mut ids = vec![None; n];
    let mut b = Board::default();
    for i in 0..n {
        let p = point(i, dims);
        if p.iter()
            .zip(dims)
            .filter(|&(&c, &d)| c > 0 && c + 1 < d)
            .count()
            > mesh
        {
            continue;
        }
        let id = b.push(
            p.iter()
                .zip(dims)
                .map(|(&x, &d)| x as f64 - (d - 1) as f64 / 2.)
                .collect(),
        )?;
        ids[i] = Some(id);
        let mut stride = 1;
        for (&x, &d) in p.iter().zip(dims) {
            if x > 0 {
                if let Some(j) = ids[i - stride] {
                    b.link(id, j)
                }
            }
            stride *= d;
        }
    }
    Ok(b)
}
pub fn diagonal(cx: &mut Context, w: usize, h: usize, m: usize) -> Result<Board> {
    if m == 0 {
        return Err("Diagonal spacing must be positive.".into());
    }
    let mut b = cuboid(cx, 2, &[w, h])?;
    for y in (0..h - 1).step_by(m) {
        for x in (0..w - 1).step_by(m) {
            let i = y * w + x;
            b.link(i, i + w + 1);
            b.link(i + 1, i + w)
        }
    }
    Ok(b)
}

pub fn sub_lattice(ev: &mut Evaluator, args: &[Value]) -> Result<Board> {
    let mut lo = vec![];
    let mut dims = vec![];
    for pair in args[0].list() {
        let [a, b] = pair.list() else {
            return Err("Each subHcublatB bound needs a lower and upper value.".into());
        };
        let lower = a.num().ceil();
        lo.push(lower);
        dims.push(value::integer(b.num().floor() - lower + 1.)?);
    }
    let n = ev.cx.lattice(&dims)?;
    let mut b = Board::default();
    let mut ids = vec![None; n];
    for (i, slot) in ids.iter_mut().enumerate() {
        let p: Vec<_> = point(i, &dims)
            .iter()
            .zip(&lo)
            .map(|(&v, x)| v as f64 + x)
            .collect();
        if ev.invoke(&args[1], vec![Value::numbers(&p)])?.boolean() {
            *slot = Some(b.push(p)?);
        }
    }
    // Invoke callbacks on original coordinates. Recenter only after all edges are known.
    let custom = matches!(args.get(2),Some(Value::Func(f)) if f.bound.iter().filter(|v|v.is_none()).count()==1);
    for (i, &id) in ids.iter().enumerate() {
        let Some(id) = id else { continue };
        if custom {
            let adj = ev.invoke(&args[2], vec![Value::numbers(&b.pos[id])])?;
            ev.cx.spend(adj.list().len().saturating_mul(dims.len()))?;
            for to in adj.list() {
                if to.list().len() != dims.len() {
                    continue;
                }
                let mut dest = 0;
                let mut stride = 1;
                for ((v, low), &d) in to.list().iter().zip(&lo).zip(&dims) {
                    let x = v.num() - low;
                    if x.fract() != 0. || x < 0. || x >= d as f64 {
                        dest = n;
                        break;
                    }
                    dest += stride * x as usize;
                    stride *= d;
                }
                if let Some(&Some(j)) = ids.get(dest) {
                    b.link(id, j)
                }
            }
        } else {
            let mut stride = 1;
            for &d in &dims {
                if (i / stride) % d + 1 < d {
                    if let Some(j) = ids[i + stride] {
                        if args.len() == 2
                            || ev
                                .invoke(
                                    &args[2],
                                    vec![Value::numbers(&b.pos[id]), Value::numbers(&b.pos[j])],
                                )?
                                .boolean()
                        {
                            b.link(id, j)
                        }
                    }
                }
                stride *= d;
            }
        }
    }
    for k in 0..dims.len() {
        let min = b.pos.iter().map(|p| p[k]).fold(f64::INFINITY, f64::min);
        let max = b.pos.iter().map(|p| p[k]).fold(f64::NEG_INFINITY, f64::max);
        for p in &mut b.pos {
            p[k] -= (min + max) / 2.
        }
    }
    Ok(b)
}
