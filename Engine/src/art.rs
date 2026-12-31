// Runtime resources live separately from the layer graph. Only explicit host
// input supplies fonts or links. The engine has no filesystem or URL resolver.
use crate::model::{Box4, Doc, Node, Pixel};
use std::sync::OnceLock;
use std::{collections::HashMap, sync::Arc};
use tiny_skia::{IntSize, Path, PathBuilder, Pixmap, Transform};
pub type Id = usize;

pub struct Ink {
    pub w: usize,
    pub h: usize,
    pub bytes: Vec<u8>,
}
pub struct Plate {
    pub bitmap: Pixmap,
    pub rect: Box4,
    pub sources: Vec<Id>,
}
type Levels = Arc<OnceLock<Vec<Pixmap>>>;
pub struct Scene {
    pub doc: Doc,
    pub input: Vec<u8>,
    pub table: Vec<u8>,
    pub shown: Vec<bool>,
    pub solo: bool,
    pub paths: HashMap<usize, Path>,
    pub images: HashMap<Id, Arc<Pixmap>>,
    pub levels: HashMap<Id, Levels>,
    pub inks: HashMap<Id, Arc<Ink>>,
    pub tint: HashMap<Id, crate::plates::Tint>,
    pub plates: HashMap<Id, Plate>,
    pub dirty: bool,
    pub letters: HashMap<(Id, usize), Path>,
    pub vector_text: Vec<bool>,
    pub used: usize,
}
pub fn path(data: &[f32]) -> Option<Path> {
    let mut p = PathBuilder::new();
    let mut i = 0;
    while i < data.len() {
        let op = data[i];
        i += 1;
        match op {
            0. | 1. => {
                let v = data.get(i..i + 2)?;
                if op == 0. {
                    p.move_to(v[0], v[1])
                } else {
                    p.line_to(v[0], v[1])
                };
                i += 2
            }
            2. => {
                let v = data.get(i..i + 6)?;
                p.cubic_to(v[0], v[1], v[2], v[3], v[4], v[5]);
                i += 6
            }
            3. => p.close(),
            4. => {
                let v = data.get(i..i + 4)?;
                p.quad_to(v[0], v[1], v[2], v[3]);
                i += 4
            }
            _ => return None,
        }
    }
    p.finish()
}
pub fn intersects(a: Box4, b: Box4) -> bool {
    a[0] <= b[2] && a[1] <= b[3] && a[2] >= b[0] && a[3] >= b[1]
}
pub fn parents(doc: &Doc, n: Id) -> impl Iterator<Item = Id> + '_ {
    std::iter::successors(doc.nodes[n].parent, |i| doc.nodes[*i].parent).take(224)
}
impl Scene {
    pub fn open(input: &[u8], table: &[u8], guides: bool) -> Result<Self, String> {
        let input = crate::decode::unpack(input)?;
        let mut doc = crate::parse::parse(&input, guides, table)?;
        if doc.boards.is_empty() && doc.layers.is_empty() {
            return Err("找不到原生畫板與圖層。".into());
        }
        let mut paths = HashMap::new();
        for node in &doc.nodes {
            for p in [&node.path, &node.clip].into_iter().flatten() {
                if let Some(v) = doc.coords.get(p.start..p.end).and_then(path) {
                    paths.insert(p.start, v);
                }
            }
        }
        // Compiled paths now own the geometry. Keep the actual raster payloads
        // only, freeing the decompression buffer before loading linked assets.
        doc.coords = Vec::new();
        let mut compact = Vec::with_capacity(
            doc.images
                .iter()
                .filter_map(|&i| doc.nodes[i].pixel.as_ref().map(|p| p.length))
                .sum(),
        );
        for &i in &doc.images {
            if let Some(p) = &mut doc.nodes[i].pixel {
                let offset = compact.len();
                compact.extend_from_slice(
                    input
                        .get(p.offset..p.offset + p.length)
                        .ok_or("影像範圍無效。")?,
                );
                p.offset = offset;
            }
        }
        let input = compact;
        let levels = doc.images.iter().map(|&i| (i, Levels::default())).collect();
        let hidden: Vec<u8> = doc.nodes.iter().map(|n| (!n.visible) as u8).collect();
        let mut s = Self {
            vector_text: vec![false; hidden.len()],
            doc,
            input,
            table: table.to_vec(),
            shown: vec![true; hidden.len()],
            solo: false,
            paths,
            images: HashMap::new(),
            levels,
            inks: HashMap::new(),
            tint: HashMap::new(),
            plates: HashMap::new(),
            dirty: true,
            letters: HashMap::new(),
            used: 0,
        };
        s.visibility(&hidden, None);
        s.tint = crate::plates::tints(&s);
        Ok(s)
    }
    pub fn visibility(&mut self, hidden: &[u8], solo: Option<Id>) -> bool {
        if hidden.len() != self.doc.nodes.len() || solo.is_some_and(|i| i >= hidden.len()) {
            return false;
        }
        self.solo = solo.is_some();
        let mut ancestors = vec![false; hidden.len()];
        if let Some(i) = solo {
            for p in parents(&self.doc, i) {
                ancestors[p] = true;
            }
        }
        // Text can be defined before the containing layer. Traverse the actual
        // hierarchy in paint order instead of assuming node IDs are ordered.
        self.shown.fill(false);
        let mut stack: Vec<_> = self
            .doc
            .root
            .children
            .iter()
            .map(|&i| (i, solo.is_none()))
            .collect();
        while let Some((i, inside)) = stack.pop() {
            let inside = inside || Some(i) == solo;
            if hidden[i] != 0 || (!inside && !ancestors[i]) {
                continue;
            }
            self.shown[i] = true;
            stack.extend(self.doc.nodes[i].children.iter().map(|&c| (c, inside)));
        }
        true
    }
    pub fn asset(&mut self, id: Id, w: u32, h: u32, bytes: &[u8], kind: u32) -> bool {
        if id >= self.doc.nodes.len()
            || w == 0
            || h == 0
            || w > 32768
            || h > 32768
            || w as u64 * h as u64 > 24000000
            || bytes.len() != w as usize * h as usize * 4
            || kind > 2
        {
            return false;
        }
        let reclaim = if kind == 1 {
            self.inks
                .get(&id)
                .filter(|p| Arc::strong_count(p) == 1)
                .map_or(0, |p| p.bytes.len())
        } else {
            self.images
                .get(&id)
                .filter(|p| Arc::strong_count(p) == 1)
                .map_or(0, |p| p.data().len())
        };
        if self.used + bytes.len() - reclaim > 576 * 1024 * 1024 {
            return false;
        }
        if kind == 1 {
            self.inks.insert(
                id,
                Arc::new(Ink {
                    w: w as usize,
                    h: h as usize,
                    bytes: bytes.to_vec(),
                }),
            );
            self.dirty = true;
        } else {
            let mut rgba = bytes.to_vec();
            if kind == 0 {
                for p in rgba.chunks_exact_mut(4) {
                    premultiply(p)
                }
            }
            let Some(image) = IntSize::from_wh(w, h).and_then(|size| Pixmap::from_vec(rgba, size))
            else {
                return false;
            };
            self.images.insert(id, Arc::new(image));
            if let Some(cache) = self.levels.get_mut(&id) {
                *cache = Levels::default();
            }
        }
        self.used = self.used + bytes.len() - reclaim;
        true
    }
    // Mip levels are shared by concurrent tiles. Never resample a low-res
    // preview to synthesize extra detail as the user zooms back in.
    pub fn filtered<'a>(&'a self, id: Id, image: &'a Pixmap, scale: f64) -> &'a Pixmap {
        if scale < 2.0 || !scale.is_finite() {
            return image;
        }
        let Some(levels) = self.levels.get(&id) else {
            return image;
        };
        let chain = levels.get_or_init(|| {
            let mut chain: Vec<Pixmap> = vec![];
            loop {
                let prev = chain.last().unwrap_or(image);
                let (w, h) = (prev.width() / 2, prev.height() / 2);
                if w < 4 || h < 4 {
                    break;
                }
                let Some(mut pix) = Pixmap::new(w, h) else {
                    break;
                };
                let transform = Transform::from_scale(
                    w as f32 / prev.width() as f32,
                    h as f32 / prev.height() as f32,
                );
                let paint = tiny_skia::PixmapPaint {
                    quality: tiny_skia::FilterQuality::Bilinear,
                    ..Default::default()
                };
                pix.draw_pixmap(0, 0, prev.as_ref(), &paint, transform, None);
                chain.push(pix);
            }
            chain
        });
        chain
            .iter()
            .take(scale.log2() as usize)
            .last()
            .unwrap_or(image)
    }

    pub fn prepare(&mut self) {
        // Linked originals supersede potentially much larger inline previews.
        for &id in &self.doc.images {
            if self.images.contains_key(&id) {
                continue;
            }
            if let Some(p) = self.doc.nodes[id].pixel.as_ref() {
                if self.used + 4 * p.width * p.height > 640 * 1024 * 1024 {
                    continue;
                }
                if let Some(pix) = embedded(&self.input, p) {
                    self.used += pix.data().len();
                    self.images.insert(id, Arc::new(pix));
                }
            }
        }
        if self.dirty {
            self.plates = crate::plates::prepare(self);
            self.dirty = false;
        }
        for &n in &self.doc.stories {
            let count = self.doc.nodes[n].glyphs.len();
            self.vector_text[n] =
                count > 0 && (0..count).all(|i| self.letters.contains_key(&(n, i)));
        }
    }
    pub fn font(&mut self, name: &str, bytes: &[u8]) -> usize {
        let Ok(face) = ttf_parser::Face::parse(bytes, 0) else {
            return 0;
        };
        let mut shapes = HashMap::new();
        let mut count = 0;
        for &n in &self.doc.stories {
            for (i, g) in self.doc.nodes[n].glyphs.iter().enumerate() {
                if g.font != name || g.ch.chars().count() != 1 {
                    continue;
                }
                let ch = g.ch.chars().next().unwrap();
                let p = shapes.entry(ch).or_insert_with(|| {
                    let mut b = Outline(PathBuilder::new());
                    face.outline_glyph(face.glyph_index(ch)?, &mut b)?;
                    b.0.finish()
                });
                if let Some(p) = p {
                    let k = g.size as f32 / face.units_per_em() as f32;
                    let (s, c) = (g.angle as f32).sin_cos();
                    if let Some(v) = p.clone().transform(Transform::from_row(
                        c * k,
                        s * k,
                        -s * k,
                        c * k,
                        g.x as f32,
                        g.y as f32,
                    )) {
                        self.letters.insert((n, i), v);
                        count += 1;
                    }
                }
            }
        }
        count
    }
}

pub fn rule(o: &Node) -> tiny_skia::FillRule {
    if o.fill_rule == "evenodd" {
        tiny_skia::FillRule::EvenOdd
    } else {
        tiny_skia::FillRule::Winding
    }
}
fn premultiply(p: &mut [u8]) {
    let a = p[3] as u16;
    if a < 255 {
        for v in &mut p[..3] {
            *v = ((*v as u16 * a + 127) / 255) as u8;
        }
    }
}
fn embedded(input: &[u8], p: &Pixel) -> Option<Pixmap> {
    let bytes = input.get(p.offset..p.offset.checked_add(p.length)?)?;
    let (w, h) = (p.width, p.height);
    let mut image = Pixmap::new(w as u32, h as u32)?;
    let cmyk = p.mode.starts_with("cmyk");
    let alpha = p.mode.ends_with('A');
    let argb = p.mode == "argb";
    for (i, dst) in image.data_mut().chunks_exact_mut(4).enumerate() {
        let j = (i / w) * p.stride + (i % w) * if argb || cmyk { 4 } else { 3 };
        let src = bytes.get(j..)?;
        if argb {
            dst[..3].copy_from_slice(src.get(1..4)?);
            dst[3] = src[0]
        } else {
            if cmyk {
                let k = 255 - *src.get(3)? as u16;
                for c in 0..3 {
                    dst[c] = (((255 - src[c] as u16) * k + 127) / 255) as u8
                }
            } else {
                dst[..3].copy_from_slice(src.get(..3)?)
            }
            dst[3] = if alpha {
                *bytes.get(p.stride * h + i)?
            } else {
                255
            };
        }
        premultiply(dst)
    }
    Some(image)
}
struct Outline(PathBuilder);
impl ttf_parser::OutlineBuilder for Outline {
    fn move_to(&mut self, x: f32, y: f32) {
        self.0.move_to(x, y)
    }
    fn line_to(&mut self, x: f32, y: f32) {
        self.0.line_to(x, y)
    }
    fn quad_to(&mut self, a: f32, b: f32, x: f32, y: f32) {
        self.0.quad_to(a, b, x, y)
    }
    fn curve_to(&mut self, a: f32, b: f32, c: f32, d: f32, x: f32, y: f32) {
        self.0.cubic_to(a, b, c, d, x, y)
    }
    fn close(&mut self) {
        self.0.close()
    }
}
