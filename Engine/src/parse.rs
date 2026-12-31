//! Non-executing parser for the native Illustrator byte stream.
//! Walk the original bytes once, jumping over raster payloads. All pixel
//! references and command ranges use indexes rather than copying artwork.
mod header;
mod images;
mod text;
use crate::model::*;
use memchr::{memchr, memchr2, memmem, memrchr};
use regex::bytes::Regex;
use std::{collections::HashMap, sync::LazyLock};

macro_rules! re {
    ($expr:literal) => {{
        static RE: LazyLock<Regex> =
            LazyLock::new(|| Regex::new(concat!(r"(?-u)", $expr)).expect("static pattern"));
        &*RE
    }};
}
use re;

fn decode(a: &[u8]) -> String {
    if let Some(body) = a.strip_prefix(&[254, 255]) {
        return encoding_rs::UTF_16BE
            .decode_without_bom_handling(body)
            .0
            .into_owned();
    }
    std::str::from_utf8(a)
        .map(str::to_owned)
        .unwrap_or_else(|_| encoding_rs::MACINTOSH.decode(a).0.into_owned())
}
fn label(bytes: &[u8]) -> String {
    // Labels are display metadata. Do not allocate unbounded decoded strings
    // from a corrupt line whose closing parenthesis lies inside image data.
    if bytes.len() > 65_536 {
        return String::new();
    }
    if !bytes.contains(&b'\\') {
        return decode(bytes);
    }
    let mut data = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let mut c = bytes[i];
        i += 1;
        if c == b'\\' && i < bytes.len() {
            match bytes[i] {
                b'0'..=b'7' => {
                    c = 0;
                    for _ in 0..3 {
                        if i == bytes.len() || !(b'0'..=b'7').contains(&bytes[i]) {
                            break;
                        }
                        c = c.wrapping_mul(8).wrapping_add(bytes[i] - b'0');
                        i += 1;
                    }
                }
                b'(' | b')' | b'\\' => {
                    c = bytes[i];
                    i += 1
                }
                _ => {}
            }
        }
        data.push(c);
    }
    decode(&data)
}

fn number(a: &[u8]) -> Option<f64> {
    // Reject non-finite and extreme values before matrix products or f32 conversion.
    if a.len() > 128 {
        return None;
    }
    std::str::from_utf8(a)
        .ok()?
        .parse::<f64>()
        .ok()
        .filter(|v| v.abs() <= 1e12)
}
fn numeric<const N: usize>(s: &[u8]) -> Option<[f64; N]> {
    let mut words = words(s);
    let mut nums = [0.0; N];
    for n in &mut nums {
        *n = number(words.next()?)?;
    }
    Some(nums)
}
fn words(s: &[u8]) -> impl DoubleEndedIterator<Item = &[u8]> {
    s.split(u8::is_ascii_whitespace).filter(|w| !w.is_empty())
}
fn parens(s: &[u8]) -> Option<&[u8]> {
    s.get(memchr(b'(', s)? + 1..memrchr(b')', s)?)
}
fn rgb(a: [f64; 3]) -> String {
    let [r, g, b] = a.map(byte);
    format!("#{r:02x}{g:02x}{b:02x}")
}
fn byte(x: f64) -> u8 {
    (x * 255.0).round() as u8
}
fn point(b: &mut Option<Box4>, x: f64, y: f64) {
    if !x.is_finite() || !y.is_finite() {
        return;
    }
    let a = b.get_or_insert([x, y, x, y]);
    a[0] = a[0].min(x);
    a[1] = a[1].min(y);
    a[2] = a[2].max(x);
    a[3] = a[3].max(y);
}
fn node(kind: &str, name: impl Into<String>) -> Node {
    Node {
        kind: kind.into(),
        name: name.into(),
        visible: true,
        original: true,
        alpha: 1.,
        ..Node::default()
    }
}

fn record(d: &mut Doc, mut item: Node) -> Result<usize, String> {
    let id = d.nodes.len();
    if id >= 250_000 {
        return Err("物件數量過多，無法全部列出。".into());
    }
    item.id = id;
    d.nodes.push(item);
    Ok(id)
}

pub fn parse(input: &[u8], guides: bool, table: &[u8]) -> Result<Doc, String> {
    if input.len() > 384 * 1024 * 1024 {
        return Err("原生資料超過 384 MiB。".into());
    }
    let mut doc = Doc {
        root: node("root", ""),
        ..Doc::default()
    };
    let first = re!(r"%AI\d+_BeginLayer").find(input).map(|m| m.start());
    let head = &input[..first.unwrap_or_else(|| input.len().min(24_000_000))];
    let start = first
        .or_else(|| memmem::find(input, b"%%EndSetup"))
        .unwrap_or(0);
    if re!(r"%AI9_ColorModel:\s*2\b").is_match(head) {
        doc.color_mode = Some("CMYK".into())
    } else if re!(r"%AI9_ColorModel:\s*1\b").is_match(head) {
        doc.color_mode = Some("RGB".into())
    }
    let table = if doc.color_mode.as_deref() == Some("RGB") {
        &[][..]
    } else {
        table
    };
    let fallback = header::boards(head, &mut doc);
    let paints = header::gradients(head, table)?;
    if let Some(ate) = re!(r"/AI11TextDocument\s*:\s*/ASCII85Decode\s*,\s*").find(head) {
        if text::stories(&head[ate.end()..], &mut doc).is_none()
            && memmem::find(input, b"/StoryIndex").is_some()
        {
            doc.warnings.push("部分文字資料未能解析".into());
        }
    }
    commands(&mut doc, input, start, guides, table, &paints)?;
    for &id in &doc.stories {
        if !doc.nodes[id].placed {
            doc.root.children.push(id)
        }
    }
    settle(&mut doc, None);
    outline(&mut doc, None, &mut HashMap::new());
    if doc.boards.is_empty() {
        if let Some([x, b, r, y]) = fallback.or(doc.root.bounds) {
            if r > x && y > b {
                doc.boards.push(Board {
                    x,
                    y,
                    w: r - x,
                    h: y - b,
                    name: if fallback.is_some() {
                        "畫板 1"
                    } else {
                        "圖稿範圍"
                    }
                    .into(),
                    selected: false,
                })
            }
        }
    }
    if doc.nodes.iter().any(|n| n.incomplete) {
        doc.warnings.push("部分文字缺少定位資料".into())
    }
    Ok(doc)
}

fn object(doc: &Doc, id: Option<usize>) -> &Node {
    match id {
        Some(i) => &doc.nodes[i],
        None => &doc.root,
    }
}
fn object_mut(doc: &mut Doc, id: Option<usize>) -> &mut Node {
    match id {
        Some(i) => &mut doc.nodes[i],
        None => &mut doc.root,
    }
}
#[derive(Default)]
struct Tree {
    stack: Vec<usize>,
    last: Option<usize>,
    backdrops: HashMap<Option<usize>, Vec<usize>>,
}
impl Tree {
    fn parent(&self) -> Option<usize> {
        self.stack.last().copied()
    }
    fn add(&mut self, d: &mut Doc, child: usize) {
        d.nodes[child].parent = self.parent();
        object_mut(d, self.parent()).children.push(child);
        self.last = Some(child);
    }
    fn append(&mut self, d: &mut Doc, obj: Node) -> Result<usize, String> {
        let id = record(d, obj)?;
        self.add(d, id);
        Ok(id)
    }
    fn enter(&mut self, d: &mut Doc, obj: Node) -> Result<usize, String> {
        if self.stack.len() >= 220 {
            return Err("群組層數超出上限。".into());
        }
        let id = self.append(d, obj)?;
        self.stack.push(id);
        Ok(id)
    }
    fn leave(&mut self) {
        if let Some(id) = self.stack.pop() {
            self.last = Some(id)
        }
    }
}

fn settle(d: &mut Doc, id: Option<usize>) -> bool {
    let mut children = std::mem::take(&mut object_mut(d, id).children);
    children.retain(|&j| settle(d, Some(j)));
    let mut bounds = None;
    let mut extent = 0.0f64;
    let mut hint = None;
    for &j in &children {
        let child = &d.nodes[j];
        extent = extent.max(if child.stroke.is_some() {
            child.width
        } else {
            child.stroke_extent
        });
        if let Some([l, b, r, t]) = child.bounds {
            point(&mut bounds, l, b);
            point(&mut bounds, r, t);
        }
        if hint.is_none() {
            hint = if child.kind == "text" {
                Some(&child.name)
            } else {
                child.hint.as_ref()
            };
        }
    }
    let hint = hint.map(|s| s.chars().take(512).collect());
    let obj = object_mut(d, id);
    obj.children = children;
    obj.stroke_extent = extent;
    if obj.kind == "group" {
        obj.hint = hint;
        if obj.children.is_empty() {
            return false;
        }
        obj.bounds = obj.clip_box.or(bounds);
    } else if obj.bounds.is_none() {
        obj.bounds = bounds;
    }
    true
}

type Seen = HashMap<([u64; 4], bool), usize>;
// Do not remove duplicate objects from the layer tree, even for a repeated
// opaque glyph. The viewer can hide the top appearance interactively.
fn outline(d: &mut Doc, id: Option<usize>, seen: &mut Seen) -> Option<(usize, usize)> {
    let obj = object(d, id);
    if let (Some(index), Some(b), Some(path)) = (id, obj.bounds, obj.path.as_ref()) {
        if obj.fill.is_some()
            && obj.stroke.is_none()
            && obj.blend.is_none()
            && obj.alpha == 1.
            && b[2] - b[0] <= 80.
            && b[3] - b[1] <= 80.
            && obj
                .grad
                .as_ref()
                .is_none_or(|g| g.stops.iter().all(|(_, s)| s.ends_with("ff")))
            && obj.parent.is_none_or(|p| {
                d.nodes[p]
                    .clip
                    .as_ref()
                    .is_none_or(|c| c.start != path.start)
            })
        {
            let key = (b.map(f64::to_bits), obj.fill_rule == "evenodd");
            let complex = obj.complex;
            if let Some(prev) = seen.insert(key, index) {
                if let Some(last) = &d.nodes[prev].path {
                    if d.coords[last.start..last.end] == d.coords[path.start..path.end] {
                        d.nodes[prev].covered_by = Some(index);
                    }
                }
            }
            return Some((1, usize::from(complex)));
        }
    }
    let boundary = obj.kind != "group"
        || obj.clip.is_some()
        || obj.blend.is_some()
        || obj.isolated
        || obj.knockout
        || obj.alpha < 1.;
    if obj.children.is_empty() {
        return None;
    }
    let mut own = HashMap::new();
    let seen = if boundary { &mut own } else { seen };
    let (mut count, mut compound, mut eligible) = (0, 0, !boundary);
    for index in 0..obj.children.len() {
        let child = object(d, id).children[index];
        if let Some((n, c)) = outline(d, Some(child), seen) {
            count += n;
            compound += c;
        } else {
            eligible = false
        }
    }
    if !eligible || count == 0 {
        return None;
    }
    if count >= 3 && compound > 0 {
        object_mut(d, id).fine_run = true
    }
    Some((count, compound))
}

struct Style {
    ink: Option<[f64; 4]>,
    fill: String,
    stroke: String,
    width: f64,
    alpha: f64,
    blend: Option<String>,
    overprint: bool,
    black: f64,
    evenodd: bool,
    cap: u8,
    join: u8,
    dash: Vec<f64>,
    grad: Option<Gradient>,
    stroke_grad: Option<Gradient>,
}
impl Default for Style {
    fn default() -> Self {
        Self {
            ink: None,
            fill: "#000000".into(),
            stroke: "#000000".into(),
            width: 1.,
            alpha: 1.,
            blend: None,
            overprint: false,
            black: 0.,
            evenodd: false,
            cap: 0,
            join: 0,
            dash: vec![],
            grad: None,
            stroke_grad: None,
        }
    }
}
impl Style {
    fn paint_color(&mut self, op: &[u8], line: &[u8], table: &[u8]) {
        let mut black = 0.;
        let mut process = None;
        let color = if matches!(op, b"g" | b"G") {
            let Some(v) = words(line).next().and_then(number) else {
                return;
            };
            rgb([v; 3])
        } else {
            let Some(ink) = numeric::<4>(line) else {
                return;
            };
            let tint = memrchr(b')', line)
                .and_then(|i| words(&line[i + 1..]).next().and_then(number))
                .unwrap_or(0.);
            if ink[..3] == [0., 0., 0.] && ink[3] > 0. {
                black = (ink[3] * (1. - tint)).clamp(0., 1.)
            }
            if let Some([_, _, _, _, r, g, b]) = numeric::<7>(line) {
                rgb([r, g, b])
            } else {
                let channels = ink.map(|x| x * (1. - tint));
                process = Some(channels);
                rgb(crate::color::cmyk(table, channels))
            }
        };
        if op.iter().all(u8::is_ascii_uppercase) {
            self.stroke = color
        } else {
            self.fill = color;
            self.ink = process;
            self.black = black
        }
    }
    fn lines(&mut self, line: &[u8], op: &[u8]) {
        let mut last = None;
        for field in words(line) {
            if let Some(x) = last {
                match field {
                    b"w" => self.width = x,
                    b"J" => self.cap = x as u8,
                    b"j" => self.join = x as u8,
                    _ => {}
                }
            }
            last = number(field);
        }
        if op == b"d" {
            self.dash.clear();
            if let (Some(i), Some(j)) = (memchr(b'[', line), memchr(b']', line)) {
                if let Some(data) = line.get(i + 1..j) {
                    self.dash
                        .extend(words(data).take(128).filter_map(number).filter(|&x| x > 0.));
                }
            }
        }
    }
}

#[derive(Default)]
struct Shape {
    path: Option<Path>,
    bounds: Option<Box4>,
    complex: bool,
    clip: bool,
    x: f64,
    y: f64,
    last_op: u8,
}
impl Shape {
    fn draw(&mut self, d: &mut Doc, line: &[u8], op: u8) -> Result<(), String> {
        if d.coords.len() >= 33_554_432 {
            return Err("路徑數量超過上限。".into());
        }
        let mut v = [0.; 6];
        let n = match op.to_ascii_lowercase() {
            b'm' | b'l' => 2,
            b'v' | b'y' => 4,
            b'c' => 6,
            b'h' => 0,
            _ => return Ok(()),
        };
        let mut it = words(line);
        for x in &mut v[..n] {
            let Some(xy) = it.next().and_then(number) else {
                return Ok(());
            };
            *x = xy;
        }
        if op == b'm' && self.path.is_none() {
            self.path = Some(Path {
                start: d.coords.len(),
                end: d.coords.len(),
            });
        }
        let Some(ref mut path) = self.path else {
            return Ok(());
        };
        let code = match op {
            b'm' => 0.,
            b'l' | b'L' => 1.,
            b'h' => 3.,
            _ => 2.,
        };
        d.coords.push(code);
        if op.eq_ignore_ascii_case(&b'v') {
            d.coords.extend_from_slice(&[self.x as f32, self.y as f32])
        }
        for p in v[..n].chunks_exact(2) {
            self.x = p[0];
            self.y = p[1];
            point(&mut self.bounds, self.x, self.y);
            d.coords.extend_from_slice(&[self.x as f32, self.y as f32]);
        }
        if op.eq_ignore_ascii_case(&b'y') {
            d.coords.extend_from_slice(&[self.x as f32, self.y as f32])
        }
        path.end = d.coords.len();
        Ok(())
    }
    fn guide(&mut self, d: &mut Doc, tree: &mut Tree, unpainted: bool) -> Result<(), String> {
        let mut obj = node(
            "path",
            if unpainted {
                "無填色及描邊路徑"
            } else {
                "參考線"
            },
        );
        obj.path = self.path.take();
        obj.bounds = self.bounds.take();
        obj.complex = self.complex;
        obj.guide = !unpainted;
        obj.unpainted = unpainted;
        obj.visible = false;
        obj.original = false;
        obj.stroke = Some("#00bccc".into());
        obj.width = 1.;
        obj.dash = vec![4., 3.];
        obj.fill_rule = "nonzero".into();
        tree.append(d, obj)?;
        Ok(())
    }
    fn paint(
        &mut self,
        d: &mut Doc,
        tree: &mut Tree,
        s: &mut Style,
        guides: bool,
        printing: bool,
    ) -> Result<(), String> {
        if self.path.is_none() {
            return Ok(());
        }
        let op = self.last_op.to_ascii_lowercase();
        let mask = self.clip;
        if mask {
            let parent = object_mut(d, tree.parent());
            parent.clip = self.path.clone();
            parent.clip_box = self.bounds;
        }
        if guides && !mask && self.last_op == b'N' {
            self.guide(d, tree, true)?
        }
        if matches!(op, b'f' | b's' | b'b') {
            let mut item = node(
                "path",
                if self.complex {
                    "複合路徑"
                } else {
                    "路徑"
                },
            );
            item.path = self.path.take();
            item.bounds = self.bounds.take();
            item.complex = self.complex;
            item.alpha = s.alpha;
            item.blend = s.blend.clone();
            item.width = s.width;
            item.cap = s.cap;
            item.join = s.join;
            item.dash = s.dash.clone();
            item.fill_rule = if s.evenodd { "evenodd" } else { "nonzero" }.into();
            if op != b's' {
                item.fill_ink = s.ink;
                item.fill = Some(s.fill.clone())
            }
            item.grad = s.grad.take();
            if op != b'f' {
                item.stroke = Some(s.stroke.clone());
                item.stroke_grad =
                    s.stroke_grad
                        .take()
                        .or_else(|| if op == b's' { item.grad.clone() } else { None });
            }
            if printing
                && s.overprint
                && item.fill.is_some()
                && item.grad.is_none()
                && item.blend.is_none()
            {
                if item.fill.as_deref() == Some("#ffffff") {
                    item.fill = None
                } else if s.black > 0. {
                    item.overprint_k = Some(s.black);
                    item.blend = Some("multiply".into())
                }
            }
            // Illustrator emits the filled clipping path after its contents.
            let behind = mask && item.fill.is_some();
            tree.append(d, item)?;
            if behind {
                // Collect backdrops separately to avoid moving all siblings
                // on each clip when a file has multiple masks in one group.
                let parent = tree.parent();
                if let Some(id) = object_mut(d, parent).children.pop() {
                    tree.backdrops.entry(parent).or_default().push(id);
                }
            }
        }
        self.path = None;
        self.bounds = None;
        self.clip = false;
        s.grad = None;
        s.stroke_grad = None;
        Ok(())
    }
}

const BLENDS: [&str; 16] = [
    "",
    "multiply",
    "screen",
    "overlay",
    "soft-light",
    "hard-light",
    "color-dodge",
    "color-burn",
    "darken",
    "lighten",
    "difference",
    "exclusion",
    "hue",
    "saturation",
    "color",
    "luminosity",
];

fn commands(
    d: &mut Doc,
    raw: &[u8],
    mut pos: usize,
    guides: bool,
    table: &[u8],
    paints: &header::Paints,
) -> Result<(), String> {
    let mut s = Style::default();
    let mut shape = Shape::default();
    let mut tree = Tree::default();
    let mut grad_name = None;
    let mut grad_stroke = false;
    let mut gradient_budget = 2_000_000usize;
    let mut free = false;
    let mut just_placed: Option<usize> = None;
    let mut closed_group: Option<usize> = None;
    let mut pending = false;
    let printing = !table.is_empty() || d.color_mode.as_deref() == Some("CMYK");
    while pos < raw.len() {
        let start = pos;
        let n = memchr2(b'\r', b'\n', &raw[pos..]).unwrap_or(raw.len() - pos);
        let mut line = raw[pos..pos + n].trim_ascii();
        pos += n + 1;
        if line.is_empty() {
            continue;
        }
        if line.starts_with(b"%AI") {
            let tag = re!(r"^%AI\d+_Begin(Place|Raster)\b").captures(line);
            if let Some(m) = tag {
                let linked = &m[1] == b"Place";
                let end_tag = if linked {
                    re!(r"%AI\d+_EndPlace\b")
                } else {
                    re!(r"%AI\d+_EndRaster\b")
                };
                let end = end_tag.find(&raw[start..]).ok_or("影像資料不完整。")?;
                pos = start + end.end();
                pending = false;
                closed_group = None;
                just_placed = None;
                if let Some(mut obj) = images::image(&raw[start..pos], start, linked) {
                    if !linked {
                        obj.alpha = s.alpha;
                        obj.blend = s.blend.clone()
                    }
                    let id = tree.append(d, obj)?;
                    d.images.push(id);
                    if linked {
                        just_placed = Some(id)
                    }
                }
            }
            continue;
        }
        if line.len() >= 15 && line.contains(&b'/') {
            if let Some(i) = re!(r"/ASCII85Decode\s*,").find(line) {
                let offset = start
                    + (raw[start..start + n].len()
                        - raw[start..start + n].trim_ascii_start().len())
                    + i.end();
                pos = offset + memmem::find(&raw[offset..], b"~>").ok_or("文字資料不完整。")? + 2;
                continue;
            }
        }
        if let Some(content) = line.strip_prefix(b"%_") {
            if !(content.ends_with(b" Lb")
                || content.ends_with(b" Ln")
                || content == b"LB"
                || content.ends_with(b" /FreeUndo ,")
                || content.ends_with(b" /StoryIndex ,"))
            {
                continue;
            }
            line = content;
        }
        if line.starts_with(b"%") {
            continue;
        }
        let mut tokens = words(line);
        let Some(op) = tokens.next_back() else {
            continue;
        };
        let first = tokens.next().unwrap_or_default();
        if line.ends_with(b" /FreeUndo ,") {
            free = number(first).is_some_and(|n| n != 0.);
            continue;
        }
        if line.ends_with(b" /StoryIndex ,") {
            if !free {
                if let Some(&id) = number(first)
                    .filter(|&x| x >= 0. && x.fract() == 0.)
                    .and_then(|x| d.stories.get(x as usize))
                {
                    if !d.nodes[id].placed {
                        tree.add(d, id);
                        d.nodes[id].placed = true
                    }
                }
            }
            continue;
        }
        let placed = just_placed.take();
        let completed = closed_group;
        if !matches!(op, b"XW" | b"Ae" | b"XP") {
            closed_group = None
        }
        if pending {
            if op == b"Xd" {
                s.alpha = 1.;
                s.blend = None
            }
            if !matches!(op, b"w" | b"d" | b"XR") {
                pending = false
            }
        }
        match op {
            b"Lb" => {
                let mut layer = node("layer", format!("圖層 {}", d.layers.len() + 1));
                layer.visible = number(first) != Some(0.);
                layer.original = layer.visible;
                layer.locked = words(line).nth(2).and_then(number) == Some(0.);
                layer.color = Some(
                    numeric::<11>(line)
                        .map(|a| rgb([a[8] / 255., a[9] / 255., a[10] / 255.]))
                        .unwrap_or_else(|| "#9983fa".into()),
                );
                let id = tree.enter(d, layer)?;
                d.layers.push(id);
            }
            b"Ln" => {
                let parent = object_mut(d, tree.parent());
                if parent.kind == "layer" {
                    if let Some(name) = parens(line).filter(|s| !s.is_empty()) {
                        parent.name = label(name)
                    }
                }
            }
            b"LB" => {
                while tree.parent().is_some_and(|i| d.nodes[i].kind != "layer") {
                    tree.leave()
                }
                tree.leave();
            }
            b"q" | b"u" => {
                tree.enter(
                    d,
                    node("group", if op == b"q" { "剪裁群組" } else { "群組" }),
                )?;
            }
            b"Q" | b"U" => {
                if tree.parent().is_some_and(|i| d.nodes[i].kind == "group") {
                    closed_group = tree.parent();
                    tree.leave();
                }
            }
            b"XW" if first == b"3" => {
                if let (Some(id), Some(name)) = (
                    tree.last,
                    parens(line).filter(|p| !p.is_empty() && !p.starts_with(b"Anon ")),
                ) {
                    d.nodes[id].name = label(name);
                }
            }
            b"Xk" | b"Xa" | b"XK" | b"XA" | b"x" | b"X" | b"k" | b"K" | b"g" | b"G" => {
                s.paint_color(op, line, table)
            }
            b"O" => s.overprint = number(first) == Some(1.),
            b"XR" => s.evenodd = number(first).is_some_and(|v| v != 0.),
            b"Xy" => {
                let mode = number(first)
                    .filter(|&n| n >= 1. && n.fract() == 0.)
                    .and_then(|n| BLENDS.get(n as usize))
                    .map(|s| s.to_string());
                let opacity = tokens.next().and_then(number).unwrap_or(1.).clamp(0., 1.);
                if let Some(id) = placed.or(completed) {
                    pending = true;
                    let item = &mut d.nodes[id];
                    item.blend = mode.clone();
                    item.alpha = opacity;
                    if completed.is_some() {
                        item.knockout = tokens.nth(1).and_then(number) == Some(1.);
                        item.isolated = tokens.next().and_then(number) == Some(1.);
                    }
                }
                s.alpha = opacity;
                s.blend = mode;
            }
            b"d" | b"j" | b"J" | b"w" | b"M" => s.lines(line, op),
            b"Bb" => grad_stroke = first == b"1",
            b"BB" => {
                grad_stroke = false;
                grad_name = None;
            }
            b"Bg" => grad_name = parens(line),
            b"Xm" => {
                if let (Some(stops), Some([x, y, _, _, x0, y0])) = (
                    grad_name.and_then(|key| paints.get(key)),
                    numeric::<6>(line),
                ) {
                    gradient_budget = gradient_budget
                        .checked_sub(stops.len())
                        .ok_or("漸層控制點過多。")?;
                    let g = Gradient {
                        start: [x0, y0, x0 + x, y0 + y],
                        stops: stops.clone(),
                    };
                    if grad_stroke {
                        s.stroke_grad = Some(g)
                    } else {
                        s.grad = Some(g)
                    }
                }
            }
            b"m" | b"l" | b"L" | b"c" | b"C" | b"V" | b"v" | b"Y" | b"y" | b"h" => {
                shape.draw(d, line, op[0])?
            }
            b"*" if first.len() == 3
                && first[0] == b'('
                && first[2] == b')'
                && b"sSfFbBnN".contains(&first[1]) =>
            {
                if guides && shape.bounds.is_some() {
                    if first[1].is_ascii_lowercase() {
                        shape.draw(d, b"", b'h')?
                    }
                    shape.guide(d, &mut tree, false)?
                }
                shape.path = None;
                shape.bounds = None;
                shape.clip = false;
                s.grad = None;
                s.stroke_grad = None;
            }
            b"W" => shape.clip = true,
            b"*u" => shape.complex = true,
            b"*U" => {
                shape.paint(d, &mut tree, &mut s, guides, printing)?;
                shape.complex = false
            }
            b"s" | b"b" | b"f" | b"n" | b"S" | b"F" | b"N" | b"B" => {
                if op[0].is_ascii_lowercase() {
                    shape.draw(d, b"", b'h')?
                }
                shape.last_op = op[0];
                if !shape.complex {
                    shape.paint(d, &mut tree, &mut s, guides, printing)?
                }
            }
            _ => {}
        }
    }
    for (parent, mut ids) in tree.backdrops {
        ids.reverse();
        let siblings = &mut object_mut(d, parent).children;
        ids.append(siblings);
        *siblings = ids;
    }
    Ok(())
}

#[cfg(test)]
mod tests;
