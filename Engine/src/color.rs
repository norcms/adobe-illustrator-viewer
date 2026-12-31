// 17^4 lattice, K varies fastest. A missing profile uses subtractive preview.
pub const TABLE: usize = 17 * 17 * 17 * 17 * 3;
pub fn cmyk(table: &[u8], ink: [f64; 4]) -> [f64; 3] {
    let ink = ink.map(|x| x.clamp(0., 1.));
    if ink == [0.; 4] {
        return [1.; 3];
    }
    if table.len() != TABLE {
        return [0, 1, 2].map(|i| (1. - ink[i]) * (1. - ink[3]));
    }
    let grid = ink.map(|n| 16. * n);
    let lo = grid.map(|n| (n as usize).min(15));
    let t = [0, 1, 2, 3].map(|i| grid[i] - lo[i] as f64);
    let mut rgb = [0.; 3];
    for vertex in 0..16 {
        let mut index = 0;
        let mut weight = 1.;
        for d in 0..4 {
            let hi = (vertex >> d) & 1;
            index = index * 17 + lo[d] + hi;
            weight *= if hi == 0 { 1. - t[d] } else { t[d] };
        }
        if weight > 0. {
            for c in 0..3 {
                rgb[c] += table[index * 3 + c] as f64 * weight / 255.;
            }
        }
    }
    rgb
}

pub fn rgba(hex: &str, alpha: f64) -> tiny_skia::Color {
    let n = u32::from_str_radix(hex.trim_start_matches('#'), 16).unwrap_or(0);
    let [r, g, b, a] = if hex.len() == 9 {
        n.to_be_bytes()
    } else {
        ((n << 8) | 255).to_be_bytes()
    };
    tiny_skia::Color::from_rgba8(r, g, b, (a as f64 * alpha).round() as u8)
}
