//! Subpixel edge channels. Draw directly into [cell, channel] so crossings
//! through unoccupied cells survive without a second dense image.
use super::GridSpec;
use crate::graph::Graph;

pub(super) fn draw(
    spec: &GridSpec,
    board: &Graph,
    slots: &[i64],
    channels: usize,
    image: &mut [f32],
) {
    let sides = &spec.side_lens;
    let px = spec.conn_px;
    let centers: Vec<_> = slots
        .iter()
        .map(|&slot| {
            let mut s = slot as usize;
            let mut point = [0.; 3];
            for (x, &side) in point.iter_mut().zip(sides) {
                // Pixel centers have integer coordinates in this frame.
                *x = ((s % side) as f64 + 0.5) * px as f64 - 0.5;
                s /= side;
            }
            point
        })
        .collect();

    for &[i, j] in &board.edges {
        let (a, b) = (centers[i.index()], centers[j.index()]);
        let distance = |k: usize| (b[k] - a[k]).abs();
        let mut major = 0;
        for k in 1..sides.len() {
            if distance(k) > distance(major) {
                major = k;
            }
        }
        // Endpoints are distinct by construction. Step along the longest axis
        // and interpolate onto the two (2D) or four (3D) adjacent centers.
        let first = a[major].min(b[major]).ceil() as usize;
        let last = a[major].max(b[major]).floor() as usize;
        for step in first..=last {
            let t = (step as f64 - a[major]) / (b[major] - a[major]);
            let mut point = [0.; 3];
            for k in 0..sides.len() {
                point[k] = a[k] + t * (b[k] - a[k]);
            }
            point[major] = step as f64;
            for corner in 0..(1 << sides.len()) {
                if corner & (1 << major) != 0 {
                    continue;
                }
                let mut weight = 1.;
                let (mut cell, mut sub) = (0, 0);
                for k in (0..sides.len()).rev() {
                    let x = point[k];
                    let up = (corner >> k) & 1;
                    let pixel = x.floor() as usize + up;
                    let f = x.fract();
                    weight *= if up == 1 { f } else { 1. - f };
                    cell = cell * sides[k] + pixel / px;
                    sub = sub * px + pixel % px;
                }
                if weight > 0. {
                    let target = &mut image[cell * channels + 1 + sub];
                    *target = target.max(weight as f32);
                }
            }
        }
    }
}
