use super::*;

pub(super) fn boards(data: &[u8], doc: &mut Doc) -> Option<Box4> {
    // Names, selection and both corners belong to the same dictionary.
    // Illustrator versions vary the order of these properties.
    for entry in re!(r"%_/Dictionary\s*:").split(data) {
        if doc.boards.len() >= 1000 {
            break;
        }
        if memmem::find(entry, b"(PositionPoint1)").is_none() {
            continue;
        }
        let mut corners = [None; 2];
        for m in re!(
            r"%_\s*([-\d.]+\s+[-\d.]+)\s+/RealPoint(?:RelToROrigin)?\s*%_\s*\(PositionPoint([12])\)"
        )
        .captures_iter(entry)
        {
            corners[usize::from(m[2][0] - b'1')] = numeric::<2>(&m[1]);
        }
        let [Some([x, y]), Some([r, b])] = corners else {
            continue;
        };
        if !(r > x && y > b && (r - x).is_finite() && (y - b).is_finite()) {
            continue;
        }
        let name = re!(r"%_\(([^\r\n]*?)\) /(?:UnicodeString|String) \(Name\)")
            .captures(entry)
            .map(|m| label(&m[1]))
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| format!("畫板 {}", doc.boards.len() + 1));
        doc.boards.push(Board {
            x,
            y,
            w: r - x,
            h: y - b,
            name,
            selected: memmem::find(entry, b"%_1 /Bool (IsArtboardSelected)").is_some(),
        });
    }
    re!(r"%%(?:HiRes)?BoundingBox:\s*((?:[-\d.]+\s+){3}[-\d.]+)")
        .captures_iter(data)
        .filter_map(|m| numeric::<4>(&m[1]))
        .last()
}

struct Stop {
    inks: [f64; 4],
    cmyk: bool,
    position: f64,
    midpoint: f64,
    alpha: f64,
}

fn interpolate(stops: &mut [Stop], table: &[u8]) -> Vec<(f64, String)> {
    stops.sort_by(|a, b| a.position.total_cmp(&b.position));
    let mut dest = Vec::new();
    for (i, a) in stops.iter().enumerate() {
        let b = stops.get(i + 1).unwrap_or(a);
        let m = a.midpoint;
        // Transfer the midpoint curve into a list of linear segments.
        // In a CMYK gradient interpolation happens before ICC conversion.
        let count = if b.position > a.position && a.cmyk == b.cmyk && (a.cmyk || m != 0.5) {
            24
        } else {
            1
        };
        let power = 0.5f64.ln() / m.max(1. - m).ln();
        for j in 0..count {
            let t = j as f64 / 24.;
            let weight = if m < 0.5 {
                1. - (1. - t).powf(power)
            } else {
                t.powf(power)
            };
            let values = std::array::from_fn(|k| a.inks[k] + (b.inks[k] - a.inks[k]) * weight);
            let position = a.position + (b.position - a.position) * t;
            let color = if a.cmyk {
                crate::color::cmyk(table, values)
            } else {
                [values[0], values[1], values[2]]
            };
            let alpha = byte(a.alpha + (b.alpha - a.alpha) * weight);
            dest.push((position, format!("{}{alpha:02x}", rgb(color))));
        }
    }
    dest
}

pub(super) type Paints<'a> = HashMap<&'a [u8], Vec<(f64, String)>>;
pub(super) fn gradients<'a>(header: &'a [u8], table: &[u8]) -> Result<Paints<'a>, String> {
    let mut paints = HashMap::new();
    let mut total = 0;
    for g in re!(r"(?s)%AI\d+_BeginGradient: ?\(([^\r\n]+?)\)(.*?)%AI\d+_EndGradient")
        .captures_iter(header)
    {
        let mut stops = Vec::new();
        for stop in re!(r"%_([-\d. ][^\r\n]*) Bs\b").captures_iter(&g[2]) {
            let row = re!(r"\(.*?\) ").replace_all(&stop[1], &b""[..]);
            let Some(v) = words(&row).take(64).map(number).collect::<Option<Vec<_>>>() else {
                continue;
            };
            let n = v.len();
            if n < 6 {
                continue;
            }
            let inks = match n {
                6 => [v[0], v[0], v[0], 0.],
                12.. => [v[4], v[5], v[6], 0.],
                _ => [v[0], v[1], v[2], v[3]],
            };
            stops.push(Stop {
                inks,
                cmyk: (7..12).contains(&n),
                position: (v[n - 1] / 100.).clamp(0., 1.),
                midpoint: (v[n - 2] / 100.).clamp(0.01, 0.99),
                alpha: v[n - 4].clamp(0., 1.),
            });
            total += 1;
            if total > 32_768 {
                return Err("漸層控制點太多。".into());
            }
        }
        if !stops.is_empty() {
            paints.insert(g.get(1).unwrap().as_bytes(), interpolate(&mut stops, table));
        }
    }
    Ok(paints)
}
