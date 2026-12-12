//! TrueType outlines are supplied by the host. Sampling and all resulting
//! graph geometry are identical in the native and browser engines.
use super::*;
use ttf_parser::{Face, GlyphId, OutlineBuilder};

#[derive(Default)]
pub struct Fonts {
    data: HashMap<String, Vec<u8>>,
    pub missing: Option<String>,
}
impl Fonts {
    pub fn register(&mut self, name: String, bytes: Vec<u8>) {
        self.data.insert(name, bytes);
    }
    pub fn rasterize(&mut self, cx: &mut Context, args: &[Value]) -> Result<Vec<Vec<bool>>> {
        let (text, name, h, v) = (args[0].text(), args[1].text(), args[2].num(), args[3].num());
        let Some(data) = self.data.get(name) else {
            self.missing = Some(name.to_owned());
            return Err(format!("Cleg needs the font '{name}'."));
        };
        if text.is_empty() || h <= 0. || v <= 0. || !h.is_finite() || !v.is_finite() {
            return Err("Text boards need nonempty text and positive scales.".into());
        }
        let font = Face::parse(data, 0).map_err(|_| "Invalid Cleg font.")?;
        let unit = f64::from(font.units_per_em());
        let metrics = font.tables().hhea;
        let asc = f64::from(metrics.ascender);
        let rows = (v * (asc - f64::from(metrics.descender)) / unit)
            .round()
            .max(1.) as usize;
        cx.spend(rows)?;
        let mut bitmap = vec![vec![]; rows];
        for ch in text.chars() {
            let id = font.glyph_index(ch).unwrap_or(GlyphId(0));
            let cols = (h * f64::from(font.glyph_hor_advance(id).unwrap_or(0)) / unit)
                .round()
                .max(1.) as usize;
            cx.spend(rows.saturating_mul(cols))?;
            let mut outline = Outline::default();
            font.outline_glyph(id, &mut outline);
            for (row, line) in bitmap.iter_mut().enumerate() {
                let mut coverage = vec![0; cols];
                for sub in 0..4 {
                    let y = asc - (row as f64 + (sub as f64 + 0.5) / 4.) * unit / v;
                    let crossings: Vec<_> = outline
                        .segments
                        .iter()
                        .filter(|[a, b]| (a[1] <= y) != (b[1] <= y))
                        .collect();
                    for (col, count) in coverage.iter_mut().enumerate() {
                        for sx in 0..4 {
                            let x = (col as f64 + (sx as f64 + 0.5) / 4.) * unit / h;
                            let mut winding = 0;
                            for &[a, b] in &crossings {
                                let cross = (b[0] - a[0]) * (y - a[1]) - (x - a[0]) * (b[1] - a[1]);
                                if a[1] <= y && cross > 0. {
                                    winding += 1
                                }
                                if a[1] > y && cross < 0. {
                                    winding -= 1
                                }
                            }
                            if winding != 0 {
                                *count += 1
                            }
                        }
                    }
                }
                line.extend(coverage.into_iter().map(|n| n >= 8));
            }
        }
        Ok(bitmap)
    }
}

type Point = [f64; 2];
#[derive(Default)]
struct Outline {
    start: Point,
    last: Point,
    segments: Vec<[Point; 2]>,
}
impl Outline {
    fn line(&mut self, to: Point) {
        self.segments.push([self.last, to]);
        self.last = to
    }
    fn curve(&mut self, at: impl Fn(f64, f64, usize) -> f64) {
        for step in 1..=12 {
            let t = step as f64 / 12.;
            self.line([at(1. - t, t, 0), at(1. - t, t, 1)])
        }
    }
}
fn point(x: f32, y: f32) -> Point {
    [x as f64, y as f64]
}
impl OutlineBuilder for Outline {
    fn move_to(&mut self, x: f32, y: f32) {
        self.start = point(x, y);
        self.last = self.start
    }
    fn line_to(&mut self, x: f32, y: f32) {
        self.line(point(x, y))
    }
    fn close(&mut self) {
        self.line(self.start)
    }
    fn quad_to(&mut self, x: f32, y: f32, a: f32, b: f32) {
        let (p, q, r) = (self.last, point(x, y), point(a, b));
        self.curve(|u, t, i| u * u * p[i] + 2. * u * t * q[i] + t * t * r[i])
    }
    fn curve_to(&mut self, x: f32, y: f32, a: f32, b: f32, c: f32, d: f32) {
        let (p, q, r, s) = (self.last, point(x, y), point(a, b), point(c, d));
        self.curve(|u, t, i| {
            u * u * u * p[i] + 3. * u * u * t * q[i] + 3. * u * t * t * r[i] + t * t * t * s[i]
        })
    }
}
