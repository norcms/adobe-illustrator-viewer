//! Read the ATE dictionary as bounded data. The lexical grammar below never
//! executes PostScript, evaluates names or looks up fonts on disk.
use super::*;
use std::ops::Index;

fn ascii85(input: &[u8]) -> Option<Vec<u8>> {
    const MAX: usize = 64_000_000;
    let mut result = Vec::with_capacity(input.len().min(MAX));
    let (mut count, mut value) = (0, 0u64);
    for line in input.split(|c| matches!(c, b'\r' | b'\n')) {
        for &ch in line.strip_prefix(b"%").unwrap_or(line) {
            if ch <= 32 {
                continue;
            }
            if ch == b'z' && count == 0 {
                count = 5;
            } else if (33..=117).contains(&ch) {
                value = value * 85 + u64::from(ch - 33);
                count += 1;
            } else {
                return None;
            }
            if count == 5 {
                if result.len() + 4 > MAX {
                    return None;
                }
                result.extend_from_slice(&u32::try_from(value).ok()?.to_be_bytes());
                value = 0;
                count = 0;
            }
        }
    }
    if count == 1 {
        return None;
    }
    if count > 1 {
        for _ in count..5 {
            value = value * 85 + 84;
        }
        if result.len() + count - 1 > MAX {
            return None;
        }
        result.extend_from_slice(&u32::try_from(value).ok()?.to_be_bytes()[..count - 1]);
    }
    Some(result)
}

#[derive(Debug)]
enum Item {
    Dict(Vec<(usize, Item)>),
    List(Vec<Item>),
    Text(String),
    Number(f64),
    Glyph,
    Null,
}
impl Index<usize> for Item {
    type Output = Self;
    fn index(&self, i: usize) -> &Self {
        match self {
            Self::Dict(d) => d
                .iter()
                .rev()
                .find(|(k, _)| *k == i)
                .map_or(&Self::Null, |(_, v)| v),
            Self::List(a) => a.get(i).unwrap_or(&Self::Null),
            _ => &Self::Null,
        }
    }
}
impl Item {
    fn list(&self) -> &[Self] {
        if let Self::List(a) = self {
            a
        } else {
            &[]
        }
    }
    fn num(&self) -> Option<f64> {
        if let Self::Number(x) = self {
            Some(*x)
        } else {
            None
        }
    }
    fn index(&self) -> Option<usize> {
        self.num()
            .filter(|&x| x >= 0. && x.fract() == 0.)
            .map(|x| x as usize)
    }
    fn text(&self) -> Option<&str> {
        if let Self::Text(s) = self {
            Some(s)
        } else {
            None
        }
    }
    fn yes(&self) -> bool {
        self.num().is_some_and(|x| x != 0.)
    }
}

struct Lexer<'a> {
    data: &'a [u8],
    left: usize,
}
impl<'a> Lexer<'a> {
    fn token(&mut self) -> Option<&'a [u8]> {
        self.left = self.left.checked_sub(1)?;
        let rest = self.data.trim_ascii_start();
        let n = match *rest.first()? {
            b'(' | b'[' | b']' => 1,
            b'<' if rest.starts_with(b"<<") => 2,
            b'>' if rest.starts_with(b">>") => 2,
            b'<' | b'>' | b')' => return None,
            _ => rest
                .iter()
                .position(|&c| c.is_ascii_whitespace() || b"()<>[]".contains(&c))
                .unwrap_or(rest.len()),
        };
        self.data = &rest[n..];
        Some(&rest[..n])
    }
    fn dict(&mut self, depth: usize) -> Option<Item> {
        let mut obj = Vec::new();
        loop {
            if depth == 0 && self.data.trim_ascii_start().is_empty() {
                break;
            }
            let key = self.token()?;
            if key == b">>" && depth != 0 {
                break;
            }
            let key = key.strip_prefix(b"/")?;
            let token = self.token()?;
            let val = self.parse_value(token, depth + 1)?;
            if let Ok(i) = std::str::from_utf8(key).ok()?.parse() {
                if obj.len() == 4096 {
                    return None;
                }
                obj.push((i, val))
            }
        }
        Some(Item::Dict(obj))
    }
    fn parse_value(&mut self, token: &[u8], depth: usize) -> Option<Item> {
        if depth > 90 {
            return None;
        }
        Some(match token {
            b"<<" => self.dict(depth)?,
            b"[" => {
                let mut a = Vec::new();
                loop {
                    let t = self.token()?;
                    if t == b"]" {
                        break;
                    }
                    a.push(self.parse_value(t, depth + 1)?);
                }
                Item::List(a)
            }
            b"(" => {
                let mut txt = Vec::new();
                let mut it = self.data.iter();
                loop {
                    match *it.next()? {
                        b')' => break,
                        b'\\' => {
                            let next = *it.next()?;
                            if !matches!(next, b'(' | b')' | b'\\') {
                                txt.push(b'\\')
                            }
                            txt.push(next)
                        }
                        c => txt.push(c),
                    }
                }
                self.data = it.as_slice();
                Item::Text(decode(&txt))
            }
            b"/G" => Item::Glyph,
            b"true" => Item::Number(1.0),
            _ => number(token).map_or(Item::Null, Item::Number),
        })
    }
}

fn rgb_style(s: &Item, fallback: &str) -> String {
    let vals = s[0][1].list();
    if let [.., r, g, b] = vals {
        rgb([r, g, b].map(|n| n.num().unwrap_or(0.)))
    } else {
        fallback.into()
    }
}

struct Run<'a> {
    font_names: &'a [&'a str],
    transform: [f64; 6],
    styles: Vec<&'a Item>,
    chars: Vec<char>,
    pos: usize,
}

impl Run<'_> {
    fn walk(&mut self, g: &Item, obj: &mut Node) -> Option<()> {
        if !matches!(g[99], Item::Glyph) {
            for child in g[6].list() {
                self.walk(child, obj)?
            }
            return Some(());
        }
        let [a, b, c, d, u, v] = self.transform;
        let run = &g[21];
        for (j, code) in run[0].list().iter().enumerate() {
            let Some(&first) = self.chars.get(self.pos) else {
                break;
            };
            let st = self.styles.get(self.pos).copied().unwrap_or(&Item::Null);
            self.pos += 1;
            let ch = if code.index() == Some(58919)
                && first == 'f'
                && self.chars.get(self.pos) == Some(&'f')
            {
                self.pos += 1;
                "ff".to_string()
            } else {
                first.to_string()
            };
            if first.is_whitespace() {
                continue;
            }
            let gx = g[8][0].num()? + run[1][j].num()?;
            let gy = g[8][1].num()? + run[2][j].num().or_else(|| run[2][0].num())?;
            let x = a * gx + c * gy + u;
            let y = v - b * gx - d * gy;
            let angle = -b.atan2(a)
                - if !run[3].list().is_empty() {
                    run[3][6 * j + 1].num()?.atan2(run[3][6 * j].num()?)
                } else {
                    0.
                };
            let size = st[1].num().filter(|&n| n != 0.).unwrap_or(12.)
                * (if st[13].index() == Some(1) { 0.583 } else { 1. })
                * a.hypot(b);
            if !(x + y + size + angle).is_finite() || size <= 0. {
                continue;
            }
            let font = st[0]
                .index()
                .and_then(|i| self.font_names.get(i))
                .copied()
                .unwrap_or("");
            obj.glyphs.push(Glyph {
                x,
                y,
                angle,
                size,
                ch,
                color: rgb_style(&st[53], "#000000"),
                stroke: st[57].yes().then(|| rgb_style(&st[54], "#ffffff")),
                weight: st[63].num().unwrap_or(0.),
                font: font.into(),
            });
            point(&mut obj.bounds, x, y - size * 0.18);
            point(
                &mut obj.bounds,
                x + size * if first.is_ascii() { 0.6 } else { 1. },
                y + size * 0.87,
            );
        }
        Some(())
    }
}

pub(super) fn stories(data: &[u8], doc: &mut Doc) -> Option<()> {
    let end = memmem::find(data, b"~>")?;
    let bytes = ascii85(&data[..end])?;
    let root = Lexer {
        data: &bytes,
        left: 4_000_000,
    }
    .dict(0)?;
    let [ox, oy] = re!(r"([-\d.]+\s+[-\d.]+)\s+/RulerOrigin")
        .captures(&data[end + 2..data.len().min(end + 112)])
        .and_then(|m| numeric::<2>(&m[1]))
        .unwrap_or([0., 0.]);
    let fonts: Vec<_> = root[0][1][0]
        .list()
        .iter()
        .map(|f| f[0][0][0].text().filter(|s| s.len() <= 256).unwrap_or(""))
        .collect();
    let frames = &root[0][8][0];
    let mut remaining = 500_000usize;
    for s in root[1][1].list() {
        let src = s[0][0].text()?;
        let chars: Vec<char> = src.chars().take(remaining + 1).collect();
        remaining = remaining.checked_sub(chars.len())?;
        let mut styles = Vec::new();
        let mut obj = node("text", "");
        for r in s[0][6][0].list() {
            let len = (chars.len() - styles.len()).min(r[1].index().unwrap_or_default());
            if len == 0 {
                continue;
            }
            let style = &r[0][0][6];
            styles.resize(styles.len() + len, style);
            if let Some(&name) = style[0].index().and_then(|i| fonts.get(i)) {
                if obj.fonts.len() < 256 && !name.is_empty() && !obj.fonts.iter().any(|f| f == name)
                {
                    obj.fonts.push(name.into())
                }
            }
        }
        let mut text = String::new();
        for (i, &c) in chars.iter().enumerate() {
            if c.is_ascii_digit() && styles.get(i).is_some_and(|s| s[13].index() == Some(1)) {
                text.push("⁰¹²³⁴⁵⁶⁷⁸⁹".chars().nth(c as usize - '0' as usize)?)
            } else {
                text.push(c)
            }
        }
        let text = text.trim_end_matches('\r').replace('\r', "\n");
        obj.name = if text.is_empty() {
            "空白文字".into()
        } else {
            text.clone()
        };
        obj.text = Some(text);
        if let Some(i) = s[1][0][0][0].index().filter(|&i| i < frames.list().len()) {
            let matrix = &frames[i][0][2][2];
            let mut transform = [1., 0., 0., 1., 0., 0.];
            for (j, n) in transform.iter_mut().enumerate() {
                *n = matrix[j].num().unwrap_or(*n)
            }
            transform[4] -= ox;
            transform[5] = oy - transform[5];
            let mut run = Run {
                font_names: &fonts,
                transform,
                styles,
                chars,
                pos: 0,
            };
            for g in s[1][2].list() {
                if run.walk(g, &mut obj).is_none() {
                    obj.incomplete = true;
                    break;
                }
            }
        } else {
            obj.incomplete = true
        }
        let id = record(doc, obj).ok()?;
        doc.stories.push(id);
    }
    Some(())
}
