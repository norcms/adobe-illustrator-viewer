use super::*;

fn size(bytes: &[u8]) -> Option<usize> {
    std::str::from_utf8(bytes).ok()?.parse().ok()
}

fn preview(data: &[u8], base: usize) -> Option<Pixel> {
    let m = re!(r"%AI\d+_BeginPlacedObjectPreview\s+(\d+) (\d+) (\d+) 32 \d+ ").captures(data)?;
    let (width, height, stride) = (size(&m[1])?, size(&m[2])?, size(&m[3])?);
    let pos = m.get(0)?.end();
    let length = stride.checked_mul(height)?;
    if width == 0
        || height == 0
        || width.checked_mul(height)? > 24_000_000
        || stride < width * 4
        || pos.checked_add(length)? > data.len()
    {
        return None;
    }
    Some(Pixel {
        mode: "argb".into(),
        width,
        height,
        stride,
        offset: base + pos,
        length,
    })
}

fn raster(data: &[u8], base: usize, width: usize, height: usize) -> Option<Pixel> {
    let area = width.checked_mul(height)?;
    if area == 0 || area > 24_000_000 {
        return None;
    }
    let m = re!(r"%%BeginData:\s*(\d+)[\r\n]+XI(?:\r\n|\r|\n)").captures(data)?;
    let pos = m.get(0)?.end();
    let (mut mode, channels) = if memmem::find(&data[..pos], b"/DeviceCMYK XN").is_some() {
        ("cmyk".to_string(), 4)
    } else if memmem::find(&data[..pos], b"/DeviceRGB XN").is_some() {
        ("rgb".to_string(), 3)
    } else {
        return None;
    };
    let stride = width * channels;
    let mut length = stride * height;
    if size(&m[1])?.abs_diff(length) > 4 {
        return None;
    }
    // XI writes the alpha plane after all interleaved color samples. It
    // is not included in the byte count on the BeginData line.
    let end = memmem::rfind(data, b"%%EndData")?;
    if end >= pos + length + area {
        mode.push('A');
        length += area
    }
    if end < pos + length {
        return None;
    }
    Some(Pixel {
        mode,
        width,
        height,
        stride,
        offset: base + pos,
        length,
    })
}

pub(super) fn image(data: &[u8], base: usize, linked: bool) -> Option<Node> {
    let (name, transform, [x1, y1, x2, y2], pixel) = if linked {
        let m = re!(r"\[ *([-\d. ]+) *\]\s*([-\d. ]+)[\r\n]+\(([^\r\n]*)\)").captures(data)?;
        let transform = numeric::<6>(&m[1])?;
        let mut corners = numeric::<4>(&m[2])?;
        if re!(r"%%FileType:\s*0\b").is_match(&data[..m.get(0)?.start()]) {
            corners.swap(1, 3)
        }
        let path = label(&m[3]);
        let name = path
            .rsplit(['/', ':', '\\'])
            .next()
            .filter(|s| !s.is_empty())
            .unwrap_or("連結影像")
            .to_string();
        (name, transform, corners, preview(data, base))
    } else {
        let m = re!(r"\[ *([-\d. ]+) *\]\s+(\d+)\s+(\d+)\s+\d+\s+Xh").captures(data)?;
        let transform = numeric::<6>(&m[1])?;
        let (w, h) = (size(&m[2])?, size(&m[3])?);
        (
            "點陣影像".into(),
            transform,
            [0., 0., w as f64, -(h as f64)],
            raster(data, base, w, h),
        )
    };
    let [a, b, c, d, u, v] = transform;
    let mut item = node("image", name);
    item.linked = linked;
    item.pixel = pixel;
    let matrix = [
        a * (x2 - x1),
        b * (x2 - x1),
        c * (y2 - y1),
        d * (y2 - y1),
        u + a * x1 + c * y1,
        v + b * x1 + d * y1,
    ];
    if !matrix.iter().all(|v| v.is_finite()) {
        return None;
    }
    item.matrix = Some(matrix);
    for x in [x1, x2] {
        for y in [y1, y2] {
            point(&mut item.bounds, u + a * x + c * y, v + b * x + d * y)
        }
    }
    Some(item)
}
