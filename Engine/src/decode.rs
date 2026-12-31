use memchr::memmem;
use std::io::Read;
pub const LIMIT: usize = 384 * 1024 * 1024;

// Cap the advertised window before constructing a decoder. A single-segment
// frame uses the content size as its window, not a window descriptor byte.
fn window(body: &[u8]) -> Option<u64> {
    let descriptor = *body.get(4)?;
    if descriptor & 32 == 0 {
        let w = *body.get(5)?;
        let base = 1u64 << (10 + (w >> 3));
        return Some(base + base / 8 * (w & 7) as u64);
    }
    let offset = 5 + [0, 1, 2, 4][(descriptor & 3) as usize];
    let size = 1 << (descriptor >> 6);
    let mut buf = [0; 8];
    buf[..size].copy_from_slice(body.get(offset..offset + size)?);
    Some(u64::from_le_bytes(buf) + if size == 2 { 256 } else { 0 })
}

pub fn unpack(input: &[u8]) -> Result<Vec<u8>, String> {
    let bad = "圖稿壓縮資料不完整或格式不支援。";
    let large = "圖稿解壓資料超出限制。";
    if input.is_empty() || input.len() > LIMIT {
        return Err(large.into());
    }
    if input.starts_with(b"%!PS") || input.starts_with(b"%%") || input.starts_with(b"%AI5_") {
        return Ok(input.to_vec());
    }
    let head = &input[..128.min(input.len())];
    let mut out = Vec::new();
    if let Some(at) = memmem::find(head, &[0x28, 0xb5, 0x2f, 0xfd]) {
        let mut src = &input[at..];
        while src.starts_with(&[0x28, 0xb5, 0x2f, 0xfd]) {
            if window(src).ok_or(bad)? > 128 * 1024 * 1024 {
                return Err(large.into());
            }
            let available = LIMIT + 1 - out.len();
            let decoder = ruzstd::decoding::StreamingDecoder::new(&mut src).map_err(|_| bad)?;
            decoder
                .take(available as u64)
                .read_to_end(&mut out)
                .map_err(|_| bad)?;
            if out.len() > LIMIT {
                return Err(large.into());
            }
        }
    } else {
        let mut pos = if let Some(at) = memmem::find(head, b"CompressedData") {
            at + 14
        } else if head[0] == 120 {
            0
        } else {
            return Err(bad.into());
        };
        while matches!(input.get(pos), Some(0 | 10 | 13 | 32)) {
            pos += 1;
        }
        let mut inflate = flate2::Decompress::new(true);
        let mut chunk = vec![0u8; 65536];
        loop {
            let start = inflate.total_in() as usize;
            let written = inflate.total_out() as usize;
            let status = inflate
                .decompress(
                    &input[pos + start..],
                    &mut chunk,
                    flate2::FlushDecompress::None,
                )
                .map_err(|_| bad)?;
            let n = inflate.total_out() as usize - written;
            if out.len() + n > LIMIT {
                return Err(large.into());
            }
            out.extend_from_slice(&chunk[..n]);
            if status == flate2::Status::StreamEnd {
                break;
            }
            if n == 0 && start == inflate.total_in() as usize {
                return Err(bad.into());
            }
        }
    }
    if out.is_empty() {
        return Err(bad.into());
    }
    Ok(out)
}

#[test]
fn decode_streams() {
    use std::io::Write;
    let raw = b"%!PS-Adobe";
    let mut z = flate2::write::ZlibEncoder::new(
        b"%AI12_CompressedData\r".to_vec(),
        flate2::Compression::fast(),
    );
    z.write_all(raw).unwrap();
    let mut b = z.finish().unwrap();
    assert_eq!(unpack(&b).unwrap(), raw);
    b.truncate(b.len() - 2);
    assert!(unpack(&b).is_err());
    let mut zs = vec![0x28, 0xb5, 0x2f, 0xfd, 32, 10, 81, 0, 0];
    zs.extend_from_slice(raw);
    assert_eq!(unpack(&zs).unwrap(), raw);
    zs[4] = 0;
    zs[5] = 240;
    assert!(unpack(&zs).is_err());
}
