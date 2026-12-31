// Shared software rasterizer. Only the visible viewport is painted. A host can
// composite and scroll the resulting premultiplied sRGB texture on its GPU.
use crate::{
    art::{intersects, rule, Id, Scene},
    color::rgba,
    model::{Box4, Gradient, Node},
};
use tiny_skia::*;

fn blend(n: &Node) -> BlendMode {
    use BlendMode::*;
    match n.blend.as_deref().unwrap_or_default() {
        "multiply" => Multiply,
        "screen" => Screen,
        "overlay" => Overlay,
        "soft-light" => SoftLight,
        "hard-light" => HardLight,
        "color-dodge" => ColorDodge,
        "color-burn" => ColorBurn,
        "darken" => Darken,
        "lighten" => Lighten,
        "difference" => Difference,
        "exclusion" => Exclusion,
        "hue" => Hue,
        "saturation" => Saturation,
        "color" => Color,
        "luminosity" => Luminosity,
        _ => SourceOver,
    }
}
fn paint(n: &Node, col: &str, gradient: Option<&Gradient>) -> Paint<'static> {
    let mut p = Paint {
        blend_mode: blend(n),
        ..Default::default()
    };
    p.set_color(rgba(col, n.alpha));
    if let Some(g) = gradient {
        let [x, y, u, v] = g.start.map(|c| c as f32);
        let stops = g
            .stops
            .iter()
            .map(|(t, c)| GradientStop::new(*t as f32, rgba(c, n.alpha)))
            .collect();
        if let Some(shader) = LinearGradient::new(
            Point::from_xy(x, y),
            Point::from_xy(u, v),
            stops,
            SpreadMode::Pad,
            Transform::identity(),
        ) {
            p.shader = shader;
        }
    }
    p
}
fn stroke(n: &Node) -> Stroke {
    let mut dash: Vec<_> = n.dash.iter().map(|&v| v as f32).collect();
    if dash.len() % 2 == 1 {
        dash.extend_from_within(..)
    }
    Stroke {
        width: n.width as f32,
        line_cap: match n.cap {
            1 => LineCap::Round,
            2 => LineCap::Square,
            _ => LineCap::Butt,
        },
        line_join: match n.join {
            1 => LineJoin::Round,
            2 => LineJoin::Bevel,
            _ => LineJoin::Miter,
        },
        dash: if dash.is_empty() {
            None
        } else {
            StrokeDash::new(dash, 0.)
        },
        ..Default::default()
    }
}

#[derive(Clone, Copy)]
struct View {
    left: f64,
    top: f64,
    scale: f64,
    w: u32,
    h: u32,
}
impl View {
    fn transform(self) -> Transform {
        let s = self.scale;
        Transform::from_row(
            s as f32,
            0.,
            0.,
            -s as f32,
            (-self.left * s) as f32,
            (self.top * s) as f32,
        )
    }
    fn region(self, o: &Node) -> Option<[u32; 4]> {
        let [l, b, r, t] = o.bounds?;
        let s = self.scale;
        let pad = 2.
            + (s * o
                .stroke_extent
                .max(if o.stroke.is_some() { o.width } else { 0. }))
            .ceil();
        let x = ((l - self.left) * s - pad).floor() as u32;
        let y = ((self.top - t) * s - pad).floor() as u32;
        let x2 = (((r - self.left) * s + pad).ceil() as u32).min(self.w);
        let y2 = (((self.top - b) * s + pad).ceil() as u32).min(self.h);
        if x2 <= x || y2 <= y {
            return None;
        }
        Some([x, y, x2 - x, y2 - y])
    }
    fn crop(self, x: u32, y: u32, w: u32, h: u32, k: u32) -> Self {
        Self {
            left: self.left + x as f64 / self.scale,
            top: self.top - y as f64 / self.scale,
            scale: self.scale * k as f64,
            w: w * k,
            h: h * k,
        }
    }
    fn image(self, [a, b, c, d, x, y]: [f64; 6], p: &Pixmap) -> Transform {
        let sx = self.scale / p.width() as f64;
        let sy = self.scale / p.height() as f64;
        Transform::from_row(
            (a * sx) as f32,
            (-b * sx) as f32,
            (c * sy) as f32,
            (-d * sy) as f32,
            ((x - self.left) * self.scale) as f32,
            ((self.top - y) * self.scale) as f32,
        )
    }
}

fn reduce(input: Pixmap, k: u32) -> Pixmap {
    if k == 1 {
        return input;
    }
    let (w, h) = (input.width() / k, input.height() / k);
    let mut out = Pixmap::new(w, h).unwrap();
    let data = input.data();
    let pitch = input.width() as usize * 4;
    for (i, p) in out.data_mut().chunks_exact_mut(4).enumerate() {
        let start = (i / w as usize * pitch + i % w as usize * 4) * k as usize;
        let mut c = [0u32; 4];
        for j in 0..k as usize {
            let offset = start + j * pitch;
            for q in data[offset..offset + 4 * k as usize].chunks_exact(4) {
                for l in 0..4 {
                    c[l] += q[l] as u32
                }
            }
        }
        for l in 0..4 {
            p[l] = ((c[l] + k * k / 2) / (k * k)) as u8
        }
    }
    out
}

struct Painter<'a> {
    s: &'a Scene,
    board: Box4,
}
impl Painter<'_> {
    #[allow(clippy::too_many_arguments)]
    fn node(
        &self,
        id: Id,
        dst: &mut Pixmap,
        view: View,
        mask: Option<&Mask>,
        knockout: bool,
        fine: Option<f64>,
        buffers: usize,
    ) {
        let s = self.s;
        let n = &s.doc.nodes[id];
        if !s.shown[id]
            || n.alpha <= 0.
            || n.covered_by.is_some_and(|i| s.shown[i])
            || !n.bounds.is_some_and(|b| intersects(b, self.board))
        {
            return;
        }
        let Some([x, y, w, h]) = view.region(n) else {
            return;
        };
        let trans = view.transform();
        let mut owned;
        let mask = if let Some(clip) = n.clip.as_ref() {
            let Some(path) = s.paths.get(&clip.start) else {
                return;
            };
            if buffers > 24000000 {
                return;
            }
            if let Some(m) = mask {
                owned = m.clone();
                owned.intersect_path(path, FillRule::Winding, true, trans);
            } else {
                owned = Mask::new(view.w, view.h).unwrap();
                owned.fill_path(path, FillRule::Winding, true, trans)
            }
            Some(&owned)
        } else {
            mask
        };
        let buffers = buffers
            + if n.clip.is_some() {
                (view.w * view.h) as usize
            } else {
                0
            };
        let group =
            n.kind == "group" && (n.isolated || n.knockout || n.blend.is_some() || n.alpha < 1.);
        // Group opacity is a boundary for duplicate suppression but need not
        // disable outline antialiasing inside a flat group of small glyphs.
        let outlined = group
            && s.tint.contains_key(&id)
            && n.children.len() >= 3
            && n.children.iter().any(|i| s.doc.nodes[*i].complex)
            && n.children.iter().all(|i| {
                s.doc.nodes[*i]
                    .bounds
                    .is_some_and(|[x, y, r, t]| r - x <= 80. && t - y <= 80.)
            });
        let detail = fine.is_none()
            && !knockout
            && (outlined
                || n.fine_run
                || n.stroke_grad.is_some()
                    && n.fill.is_none()
                    && n.blend.is_none()
                    && n.width < 4.)
            && (0.3..=2.5).contains(&view.scale)
            && (outlined || w * h <= 210000);
        if group || detail {
            let k = if detail {
                if w * h < 90000 {
                    4
                } else {
                    2
                }
            } else if n.knockout && n.children.len() > 1 && w * h < 16384 {
                4
            } else {
                1
            };
            let cost = 4 * w as usize * h as usize * k as usize * k as usize;
            if buffers + cost > 48000000 {
                return;
            }
            let mut buf = Pixmap::new(w * k, h * k).unwrap();
            let v = view.crop(x, y, w, h, k);
            if detail && n.path.is_some() {
                self.node(id, &mut buf, v, None, false, Some(0.), buffers + cost)
            } else {
                let weight = detail
                    .then(|| 1.0_f64.min(view.scale * 1.6).min(2.5 - view.scale) / view.scale);
                for &child in &n.children {
                    self.node(child, &mut buf, v, None, n.knockout, weight, buffers + cost)
                }
            }
            let mut p = PixmapPaint {
                opacity: if group { n.alpha as f32 } else { 1. },
                blend_mode: blend(n),
                ..Default::default()
            };
            let mut layer = reduce(buf, k);
            if let Some(tint) = s.tint.get(&id).filter(|t| s.shown[t.backdrop]) {
                tint.apply(&mut layer, dst, x, y);
                p.opacity = 1.;
            }
            dst.draw_pixmap(
                x as i32,
                y as i32,
                layer.as_ref(),
                &p,
                Transform::identity(),
                mask,
            );
            return;
        }
        if let Some(span) = &n.path {
            let Some(path) = s.paths.get(&span.start) else {
                return;
            };
            let rule = rule(n);
            if let Some(fill) = &n.fill {
                if knockout {
                    let erase = Paint {
                        blend_mode: BlendMode::DestinationOut,
                        ..Default::default()
                    };
                    dst.fill_path(path, &erase, rule, trans, mask);
                }
                let mut p = paint(n, fill, n.grad.as_ref());
                if let Some(plate) = s
                    .plates
                    .get(&id)
                    .filter(|p| p.sources.iter().all(|i| s.shown[*i]))
                {
                    let [l, b, r, t] = plate.rect;
                    let ts = Transform::from_row(
                        ((r - l) / plate.bitmap.width() as f64) as f32,
                        0.,
                        0.,
                        ((b - t) / plate.bitmap.height() as f64) as f32,
                        l as f32,
                        t as f32,
                    );
                    p.shader = Pattern::new(
                        plate.bitmap.as_ref(),
                        SpreadMode::Pad,
                        FilterQuality::Bilinear,
                        1.,
                        ts,
                    );
                    p.blend_mode = BlendMode::SourceOver;
                }
                if let Some(weight) = fine.filter(|v| *v > 0.) {
                    let extra = Stroke {
                        width: (weight * if n.grad.is_some() { 0.28 } else { 0.30 }) as f32,
                        line_join: LineJoin::Round,
                        ..Default::default()
                    };
                    dst.stroke_path(path, &p, &extra, trans, mask);
                }
                dst.fill_path(path, &p, rule, trans, mask)
            }
            if let Some(outline) = n.stroke.as_ref().filter(|_| n.width > 0.) {
                dst.stroke_path(
                    path,
                    &paint(n, outline, n.stroke_grad.as_ref()),
                    &stroke(n),
                    trans,
                    mask,
                );
            }
        } else if n.kind == "text" && (s.vector_text[id] || !s.images.contains_key(&id)) {
            for (i, g) in n.glyphs.iter().enumerate() {
                if let Some(path) = s.letters.get(&(id, i)) {
                    if let Some(color) = &g.stroke {
                        let line = Stroke {
                            width: g.weight as f32,
                            line_join: LineJoin::Round,
                            ..Default::default()
                        };
                        dst.stroke_path(path, &paint(n, color, None), &line, trans, mask)
                    }
                    dst.fill_path(
                        path,
                        &paint(n, &g.color, None),
                        FillRule::Winding,
                        trans,
                        mask,
                    )
                }
            }
        } else if let Some(img) = s.images.get(&id) {
            let [l, b, r, t] = n.bounds.unwrap();
            let m = n.matrix.unwrap_or([r - l, 0., 0., b - t, l, t]);
            let p = PixmapPaint {
                quality: FilterQuality::Bilinear,
                opacity: n.alpha as f32,
                blend_mode: blend(n),
            };
            let reduction = (img.width() as f64 / m[0].hypot(m[1]))
                .min(img.height() as f64 / m[2].hypot(m[3]))
                / view.scale;
            let img = s.filtered(id, img, reduction);
            dst.draw_pixmap(0, 0, img.as_ref(), &p, view.image(m, img), mask);
        } else {
            for &child in &n.children {
                self.node(child, dst, view, mask, false, fine, buffers)
            }
        }
    }
    fn tile(&self, view: View) -> Pixmap {
        let mut dst = Pixmap::new(view.w, view.h).unwrap();
        if !self.s.solo {
            dst.fill(Color::WHITE)
        }
        for &id in &self.s.doc.root.children {
            self.node(id, &mut dst, view, None, false, None, 0)
        }
        dst
    }
}

impl Scene {
    pub fn render(
        &mut self,
        board: usize,
        x: f64,
        y: f64,
        scale: f64,
        w: u32,
        h: u32,
    ) -> Option<Vec<u8>> {
        if w == 0
            || h == 0
            || w > 16384
            || h > 16384
            || w * h > 16777216
            || !scale.is_finite()
            || scale <= 0.
            || scale > 4096.
            || !x.is_finite()
            || !y.is_finite()
        {
            return None;
        }
        self.prepare();
        let b = self.doc.boards.get(board)?;
        let view = View {
            left: b.x + x,
            top: b.y - y,
            scale,
            w,
            h,
        };
        let painter = Painter {
            s: self,
            board: [b.x, b.y - b.h, b.x + b.w, b.y],
        };
        const SIDE: u32 = 640;
        if w <= SIDE && h <= SIDE {
            return Some(painter.tile(view).take());
        }
        let mut out = vec![0; 4 * w as usize * h as usize];
        let pitch = w as usize * 4;
        let process = |index: usize, block: &mut [u8]| {
            let y = index as u32 * SIDE;
            let th = SIDE.min(h - y);
            for x in (0..w).step_by(SIDE as usize) {
                let tw = SIDE.min(w - x);
                let tile = painter.tile(view.crop(x, y, tw, th, 1));
                for (row, src) in tile.data().chunks_exact(tw as usize * 4).enumerate() {
                    let pos = row * pitch + x as usize * 4;
                    block[pos..pos + src.len()].copy_from_slice(src);
                }
            }
        };
        let rows = out.chunks_mut(pitch * SIDE as usize).enumerate();
        #[cfg(target_arch = "wasm32")]
        for (index, block) in rows {
            process(index, block)
        }
        #[cfg(not(target_arch = "wasm32"))]
        std::thread::scope(|scope| {
            let mut rows = rows.peekable();
            while rows.peek().is_some() {
                let jobs: Vec<_> = rows
                    .by_ref()
                    .take(4)
                    .map(|(i, part)| scope.spawn(move || process(i, part)))
                    .collect();
                for job in jobs {
                    job.join().expect("render tile")
                }
            }
        });
        Some(out)
    }
    pub fn hit(&self, board: usize, x: f64, y: f64) -> Option<usize> {
        let b = self.doc.boards.get(board)?;
        let (x, y) = (b.x + x, b.y - y);
        let t = Transform::from_translate((1.5 - x) as f32, (1.5 - y) as f32);
        let covers = |p: &Path, rule: FillRule| {
            let mut m = Mask::new(3, 3).unwrap();
            m.fill_path(p, rule, true, t);
            m.data()[4] > 20
        };
        let mut stack = self.doc.root.children.clone();
        while let Some(i) = stack.pop() {
            let o = &self.doc.nodes[i];
            let pad = if o.stroke.is_some() {
                2.0 + o.width * 0.5
            } else {
                o.stroke_extent
            };
            if !self.shown[i]
                || !o
                    .bounds
                    .is_some_and(|v| intersects(v, [x - pad, y - pad, x + pad, y + pad]))
            {
                continue;
            }
            if let Some(c) = &o.clip {
                if !self
                    .paths
                    .get(&c.start)
                    .is_some_and(|p| covers(p, FillRule::Winding))
                {
                    continue;
                }
            }
            if !o.children.is_empty() {
                stack.extend(&o.children);
                continue;
            }
            if let Some(path) = o.path.as_ref().and_then(|p| self.paths.get(&p.start)) {
                if o.fill.is_some() && covers(path, rule(o)) {
                    return Some(i);
                }
                if o.stroke.is_some() {
                    let mut line = stroke(o);
                    line.width = line.width.max(3.);
                    let mut pix = Pixmap::new(3, 3).unwrap();
                    pix.stroke_path(path, &Paint::default(), &line, t, None);
                    if pix.data()[19] > 20 {
                        return Some(i);
                    }
                }
            } else if o.kind == "text" {
                return Some(i);
            } else if let Some(img) = self.images.get(&i) {
                if let Some([a, b, c, d, u, v]) = o.matrix {
                    let det = a * d - b * c;
                    let (sx, sy) = (
                        ((x - u) * d - (y - v) * c) / det,
                        ((y - v) * a - (x - u) * b) / det,
                    );
                    if (0.0..1.).contains(&sx)
                        && (0.0..1.).contains(&sy)
                        && img
                            .pixel(
                                (sx * img.width() as f64) as u32,
                                (sy * img.height() as f64) as u32,
                            )
                            .is_some_and(|p| p.alpha() > 15)
                    {
                        return Some(i);
                    }
                }
            }
        }
        None
    }
}
