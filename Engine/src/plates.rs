// Rebuild only K-only overprints with a fully covering CMYK source. Other
// stacks keep the ordinary blend mode. See tests/overprint.cjs for the model.
use crate::{
    art::{intersects, parents, Id, Plate, Scene},
    color::{cmyk, TABLE},
    model::Box4,
};
use std::collections::{HashMap, HashSet};
use tiny_skia::{FillRule, Mask, Pixmap, Transform};

struct Sample<'a> {
    bytes: &'a [u8],
    w: usize,
    h: usize,
    alpha: f64,
    plane: usize,
    m: [f64; 6],
    det: f64,
}
impl<'a> Sample<'a> {
    fn at(&self, x: f64, y: f64) -> Option<[f64; 3]> {
        let [a, b, c, d, u, v] = self.m;
        let (x, y) = (x - u, y - v);
        let (s, t) = ((x * d - y * c) / self.det, (y * a - x * b) / self.det);
        if !(0.0..1.).contains(&s) || !(0.0..1.).contains(&t) {
            return None;
        }
        let i = (s * self.w as f64) as usize + (t * self.h as f64) as usize * self.w;
        let a = if self.plane > 0 {
            self.bytes[self.plane + i] as f64 / 255.
        } else {
            1.
        };
        Some([0, 1, 2].map(|j| 1. - self.bytes[4 * i + j] as f64 * a * self.alpha / 255.))
    }
}
fn sample(s: &Scene, id: Id) -> Option<Sample<'_>> {
    let o = &s.doc.nodes[id];
    let m = o.matrix?;
    let det = m[0] * m[3] - m[1] * m[2];
    if !det.is_finite() || det.abs() < 1e-10 {
        return None;
    }
    let (bytes, w, h, plane) = if o.linked {
        if o.blend.is_some() || o.alpha < 1. {
            return None;
        }
        let p = s.inks.get(&id)?;
        (&p.bytes[..], p.w, p.h, 0)
    } else {
        let p = o.pixel.as_ref()?;
        if o.blend.as_deref() != Some("multiply") || !p.mode.starts_with("cmyk") {
            return None;
        }
        (
            s.input.get(p.offset..p.offset + p.length)?,
            p.width,
            p.height,
            if p.mode == "cmykA" {
                p.width * p.height * 4
            } else {
                0
            },
        )
    };
    if bytes.len() < w * h * 4 + plane / 4 {
        return None;
    }
    Some(Sample {
        bytes,
        w,
        h,
        plane,
        m,
        det,
        alpha: o.alpha,
    })
}
fn extent(s: &Scene, id: Id) -> Option<Box4> {
    let mut r = s.doc.nodes[id].bounds?;
    for i in parents(&s.doc, id) {
        let p = &s.doc.nodes[i];
        if p.blend.is_some() || p.isolated || p.knockout || p.alpha < 1. {
            return None;
        }
        if let Some(b) = p.clip_box {
            r = [
                r[0].max(b[0]),
                r[1].max(b[1]),
                r[2].min(b[2]),
                r[3].min(b[3]),
            ]
        }
    }
    (r[2] > r[0] && r[3] > r[1]).then_some(r)
}
struct Budget {
    pixels: usize,
    checks: usize,
}
fn plate(s: &Scene, n: Id, k: f64, budget: &mut Budget) -> Option<Plate> {
    let rect = extent(s, n)?;
    let [l, b, r, t] = rect;
    let ancestors: HashSet<_> = parents(&s.doc, n).collect();
    let mut clips = HashSet::new();
    let mut samples = Vec::new();
    let mut sources = Vec::new();
    for i in (0..n).rev() {
        budget.checks = budget.checks.checked_sub(1)?;
        let item = &s.doc.nodes[i];
        if !item.bounds.is_some_and(|e| intersects(e, rect))
            || matches!(&*item.kind, "layer" | "group")
        {
            continue;
        }
        if item.kind == "path"
            && (item.guide || item.unpainted || item.fill.is_none() && item.stroke.is_none())
        {
            continue;
        }
        if item.kind != "image" || sources.len() > 8 {
            return None;
        }
        let area = extent(s, i)?;
        samples.push(sample(s, i)?);
        sources.push(i);
        for j in parents(&s.doc, i) {
            if !ancestors.contains(&j) {
                if let Some(p) = &s.doc.nodes[j].clip {
                    clips.insert(p.start);
                }
            }
        }
        if item.linked {
            if area[0] > l || area[1] > b || area[2] < r || area[3] < t {
                return None;
            }
            break;
        }
    }
    if !s.doc.nodes[*sources.last()?].linked {
        return None;
    }
    let (ww, hh) = (r - l, t - b);
    let ratio = 3.0_f64
        .min((budget.pixels.min(1000000) as f64 / (ww * hh)).sqrt())
        .min(4096. / ww)
        .min(4096. / hh);
    let w = (ww * ratio).max(1.) as u32;
    let h = (hh * ratio).max(1.) as u32;
    if w as usize * h as usize > budget.pixels {
        return None;
    }
    budget.pixels -= w as usize * h as usize;
    if !clips.is_empty() {
        let sx = w as f64 / ww;
        let sy = h as f64 / hh;
        let transform = Transform::from_row(
            sx as f32,
            0.,
            0.,
            -sy as f32,
            (-l * sx) as f32,
            (t * sy) as f32,
        );
        for id in clips {
            let mut m = Mask::new(w, h)?;
            m.fill_path(s.paths.get(&id)?, FillRule::Winding, true, transform);
            if m.data().iter().any(|a| *a < 255) {
                return None;
            }
        }
    }
    let base = samples.pop()?;
    let mut bitmap = Pixmap::new(w, h)?;
    for (i, p) in bitmap.data_mut().chunks_exact_mut(4).enumerate() {
        let x = l + ((i % w as usize) as f64 + 0.5) * ww / w as f64;
        let y = t - ((i / w as usize) as f64 + 0.5) * hh / h as f64;
        let mut a = base.at(x, y)?;
        for layer in &samples {
            if let Some(q) = layer.at(x, y) {
                for j in 0..3 {
                    a[j] *= q[j]
                }
            }
        }
        let rgb = cmyk(&s.table, [1. - a[0], 1. - a[1], 1. - a[2], k]);
        for j in 0..3 {
            p[j] = (rgb[j] * 255.).round() as u8
        }
        p[3] = 255;
    }
    Some(Plate {
        bitmap,
        rect,
        sources,
    })
}
pub fn prepare(s: &Scene) -> HashMap<Id, Plate> {
    let mut map = HashMap::new();
    if s.table.len() != TABLE || s.inks.is_empty() {
        return map;
    }
    let mut budget = Budget {
        pixels: 4000000,
        checks: 2000000,
    };
    for o in &s.doc.nodes {
        if budget.checks == 0 || budget.pixels == 0 || map.len() >= 256 {
            break;
        }
        if let Some(k) = o.overprint_k {
            if k > 0. && k < 1. && o.alpha >= 1. && o.grad.is_none() {
                if let Some(p) = plate(s, o.id, k, &mut budget) {
                    map.insert(o.id, p);
                }
            }
        }
    }
    map
}

// Normal opacity in a CMYK document mixes inks before display conversion.
// For a single-ink group over a known opaque process fill, derive the source
// needed by the premultiplied compositor. Preserve per-pixel coverage and
// fall back to ordinary alpha where another image or path covers the fill.
pub struct Tint {
    pub backdrop: Id,
    background: [u8; 3],
    source: [u8; 3],
    opacity: u16,
}
impl Tint {
    pub fn apply(&self, layer: &mut Pixmap, dst: &Pixmap, x: u32, y: u32) {
        let w = layer.width() as usize;
        let pitch = dst.width() as usize;
        for (i, px) in layer.data_mut().chunks_exact_mut(4).enumerate() {
            if px[3] == 0 {
                continue;
            }
            let j = 4 * ((y as usize + i / w) * pitch + x as usize + i % w);
            if dst.data()[j + 3] != 255 || dst.data()[j..j + 3] != self.background {
                // Opacity is already baked into the ink mixture. Apply it
                // explicitly to premultiplied pixels outside that backdrop.
                for value in px {
                    *value = ((*value as u16 * self.opacity + 127) / 255) as u8;
                }
                continue;
            }
            for (c, v) in self.source.iter().enumerate() {
                px[c] = ((*v as u16 * px[3] as u16 + 127) / 255) as u8;
            }
        }
    }
}
pub fn tints(s: &Scene) -> HashMap<Id, Tint> {
    let doc = &s.doc;
    let mut out = HashMap::new();
    if doc.color_mode.as_deref() != Some("CMYK") || s.table.len() != TABLE {
        return out;
    }
    let mut budget = 1_000_000usize;
    let flat = |n: &crate::model::Node| {
        n.path.is_some()
            && n.fill.is_some()
            && n.stroke.is_none()
            && n.grad.is_none()
            && n.alpha == 1.
            && n.blend.is_none()
            && n.fill_ink.is_some()
    };
    for group in &doc.nodes {
        if group.kind != "group"
            || group.alpha >= 1.
            || group.alpha < 0.01
            || group.blend.is_some()
            || group.knockout
        {
            continue;
        }
        let Some(rect) = group.bounds else { continue };
        let Some(&first) = group.children.first() else {
            continue;
        };
        let Some(ink) = doc.nodes[first].fill_ink else {
            continue;
        };
        if !group
            .children
            .iter()
            .all(|&j| flat(&doc.nodes[j]) && doc.nodes[j].fill_ink == Some(ink))
        {
            continue;
        }
        for n in doc.nodes[..group.id].iter().rev() {
            if budget == 0 {
                return out;
            }
            budget -= 1;
            if !flat(n) {
                continue;
            }
            let Some([l, b, r, t]) = n.bounds else {
                continue;
            };
            if l > rect[0] || b > rect[1] || r < rect[2] || t < rect[3] {
                continue;
            }
            if extent(s, n.id).is_none() {
                continue;
            }
            let bg = n.fill_ink.unwrap();
            let a = group.alpha;
            let mixed = cmyk(
                &s.table,
                [0, 1, 2, 3].map(|i| bg[i] * (1. - a) + ink[i] * a),
            );
            let back = cmyk(&s.table, bg);
            let source = mixed.map(|v| (v * 255.).round() as u8);
            let background = back.map(|v| (v * 255.).round() as u8);
            out.insert(
                group.id,
                Tint {
                    backdrop: n.id,
                    opacity: (a * 255.).round() as u16,
                    background,
                    source,
                },
            );
            break;
        }
    }
    out
}
