use super::*;

#[test]
fn multi_layer_fixture() {
    let d = parse(include_bytes!("../../../tests/multilayer.ai"), false, &[]).unwrap();
    assert_eq!(
        d.layers
            .iter()
            .map(|&i| d.nodes[i].name.as_str())
            .collect::<Vec<_>>(),
        ["底色", "Shapes", "Orange (front)", "Hidden layer"]
    );
    assert_eq!(d.nodes[d.layers[2]].parent, Some(d.layers[1]));
    assert!(d.nodes[d.layers[0]].locked);
    assert!(!d.nodes[d.layers[3]].visible);
    assert_eq!(d.nodes[1].fill.as_deref(), Some("#262e52"));
    assert_eq!((d.boards[0].w, d.boards[0].h), (480., 300.));
}

#[test]
fn boards_clipping_guides_and_eps_orientation() {
    let source = br"%!PS-Adobe-3.0
%%BoundingBox: -50 -10 700 750
%_/Dictionary :
%_0 300 /RealPointRelToROrigin
%_ (PositionPoint1) ,
%_(Panel) /UnicodeString (Name) ,
%_200 0 /RealPointRelToROrigin
%_ (PositionPoint2) ,
%_; ,
%_/Dictionary :
%_1 /Bool (IsArtboardSelected) ,
%_600 0 /RealPoint
%_ (PositionPoint2) ,
%_0 300 /RealPoint
%_ (PositionPoint1) ,
%_(Spread\0402) /String (Name) ,
%_; ,
%AI5_BeginLayer
1 1 0 1 0 0 1 0 90 120 240 0 50 0 Lb
(Art) Ln
0 90 m
200 90 L
(N) *
8 10 m
60 50 L
N
q
%AI5_BeginPlace
%%FileType: 0
[1 0 0 1 5 6] 0 0 100 70 4 4 0
(/links/picture.eps)
%AI5_EndPlace
0 0.3 0 0 0 Xy
0 0 Xd
0 0 1 0 k
10 10 m
50 10 L
50 50 L
h
W
f
Q
LB";
    let d = parse(source, true, &[]).unwrap();
    assert_eq!(d.boards.len(), 2);
    assert_eq!(d.boards[0].w, 200.);
    assert_eq!(d.boards[1].name, "Spread 2");
    assert!(d.boards[1].selected);
    assert!(d.nodes[1].guide && !d.nodes[1].visible);
    assert!(d.nodes[2].unpainted && !d.nodes[2].original);
    let group = &d.nodes[3];
    assert_eq!(group.children, [5, 4]);
    assert_eq!(group.bounds, Some([10., 10., 50., 50.]));
    assert_eq!(
        group.clip.as_ref().unwrap().start,
        d.nodes[5].path.as_ref().unwrap().start
    );
    let photo = &d.nodes[4];
    assert_eq!(photo.name, "picture.eps");
    assert_eq!(photo.matrix, Some([100., 0., 0., -70., 5., 76.]));
    assert_eq!(photo.alpha, 0.3);
    assert_eq!(d.nodes[5].alpha, 1.);
    assert_eq!(parse(source, false, &[]).unwrap().nodes.len(), 4);
}

#[test]
fn binary_ranges_and_alpha_plane() {
    let mut source=b"%!PS\r%AI5_BeginLayer\r1 1 1 Lb\r1 0.5 0 0 1 Xy\r%AI5_BeginRaster\r/DeviceCMYK XN\r[ 1 0 0 1 40 30 ] 2 1 0 Xh\r%%BeginData: 11\rXI\n".to_vec();
    let data = [0, 0, 0, 0, 0, 0, 0, 255, 42, 128];
    source.extend_from_slice(&data);
    source.extend_from_slice(b"%%EndData\r%AI5_EndRaster\r%AI5_BeginPlace\r%%FileType: 1\r[1 0 0 1 0 0] 0 0 1 1\r(a.png)\r%AI26_BeginPlacedObjectPreview\r1 1 4 32 17 \xff\x00\x20\x01\r%AI26_EndPlacedObjectPreview\r%AI5_EndPlace\rLB");
    let d = parse(&source, false, &[]).unwrap();
    assert_eq!(d.images.len(), 2);
    let image = &d.nodes[d.images[0]];
    assert_eq!(image.bounds, Some([40., 29., 42., 30.]));
    assert_eq!(image.alpha, 0.5);
    let mask = image.pixel.as_ref().unwrap();
    assert_eq!(mask.mode, "cmykA");
    assert_eq!(source[mask.offset..mask.offset + mask.length], data);
    let preview = d.nodes[d.images[1]].pixel.as_ref().unwrap();
    assert_eq!(preview.mode, "argb");
    assert_eq!(
        source[preview.offset..preview.offset + preview.length],
        [255, 0, 32, 1]
    );
}

#[test]
fn gradient_stroke_and_four_plate_overprint() {
    let source = b"%!PS
%AI9_ColorModel: 2
%AI5_BeginGradient: (Ink)
%_0 0 0 1 (Ink) 0 0 5 1 6 50 100 Bs
%_0 0 0 0 (Paper) 0 0 5 1 6 75 50 Bs
%_0 0 0 1 (Ink) 0 0 5 1 6 25 0 Bs
%AI5_EndGradient
%AI5_BeginLayer
1 1 1 Lb
2 w
0.5 g
10 90 m
90 90 L
1 Bb
1 (Ink) 0 0 0 1 Bg
80 0 0 -4 10 92 Xm
b
1 BB
1 O
0 0 0 0 k
0 0 m
10 10 L
f
0 0 0 0.7 k
10 10 m
20 20 L
f
LB";
    let d = parse(source, false, &[]).unwrap();
    let line = &d.nodes[1];
    let paint = line.stroke_grad.as_ref().unwrap();
    assert_eq!(paint.start, [10., 92., 90., 92.]);
    assert_eq!(line.fill.as_deref(), Some("#808080"));
    assert_eq!(line.width, 2.);
    for x in [0.125, 0.875] {
        assert_eq!(
            paint.stops.iter().find(|s| s.0 == x).unwrap().1,
            "#808080ff"
        );
    }
    assert_eq!(d.nodes[2].fill, None);
    assert_eq!(d.nodes[3].overprint_k, Some(0.7));
    assert_eq!(d.nodes[3].blend.as_deref(), Some("multiply"));
}

#[test]
fn opaque_coverage_and_group_appearance() {
    let shape = "*u\n0 0 m\n10 0 L\n10 10 L\nf\n*U\n";
    let data=format!("%!PS\n%AI5_BeginLayer\n1 1 1 Lb\nu\n{}U\n0 1 0 0 0 Xy\n0 0 Xd\nu\n0 0.25 0 0 0 Xy\n{}U\n9 () XW\n0 Ae\n(Adobe Path Blends) 1 0 6 XP\n1 0.35 0 1 0 Xy\n0 0 Xd\n{}LB",shape.repeat(3),shape.repeat(2),shape);
    let d = parse(data.as_bytes(), true, &[]).unwrap();
    assert!(d.nodes[1].fine_run);
    assert_eq!(d.nodes[2].covered_by, Some(3));
    assert_eq!(d.nodes[3].covered_by, Some(4));
    assert_eq!(d.nodes[4].covered_by, Some(8));
    assert!(d.nodes[5].knockout);
    assert_eq!(d.nodes[5].alpha, 0.35);
    assert_eq!(d.nodes[5].blend.as_deref(), Some("multiply"));
    assert_eq!(d.nodes[6].alpha, 0.25);
    assert_eq!(d.nodes[6].covered_by, None);
    assert_eq!(d.nodes[8].alpha, 1.);
    assert_eq!(d.nodes[8].blend, None);
}

fn encode85(bytes: &[u8]) -> Vec<u8> {
    let mut data = Vec::new();
    for chunk in bytes.chunks(4) {
        let mut buf = [0u8; 4];
        buf[..chunk.len()].copy_from_slice(chunk);
        let mut n = u32::from_be_bytes(buf);
        let mut word = [0; 5];
        for c in word.iter_mut().rev() {
            *c = (n % 85) as u8 + 33;
            n /= 85;
        }
        data.extend_from_slice(&word[..chunk.len() + 1]);
    }
    data
}

#[test]
fn live_text_placement_and_superscripts() {
    let data = b"/0 <<
    /1 << /0 [ << /0 << /0 << /0 (Font) >> >> >> ] >>
    /8 << /0 [ << /0 << /2 << /2 [1 0 0 1 40 50] >> >> >> ] >>
    >>
    /1 << /1 [ <<
      /0 << /0 (\xfe\xff\x00A\x002) /6 << /0 [
        << /1 1 /0 << /0 << /6 << /0 0 /1 20 >> >> >> >>
        << /1 1 /0 << /0 << /6 << /0 0 /1 20 /13 1 >> >> >> >>
      ] >> >>
      /1 << /0 [ [0] ] /2 [ <<
        /99 /G /8 [1 2] /21 << /0 [100 101] /1 [3 13] /2 [4] >>
      >> ] >>
    >> ] >>";
    let mut input = b"%!PS\r/AI11TextDocument : /ASCII85Decode ,\r%".to_vec();
    input.extend_from_slice(&encode85(data));
    input.extend_from_slice(
        b"~>\r10 100 /RulerOrigin ,\r%AI5_BeginLayer\r1 1 1 Lb\r%_0 /StoryIndex ,\rLB",
    );
    let d = parse(&input, false, &[]).unwrap();
    assert!(d.warnings.is_empty());
    assert_eq!(d.stories.len(), 1);
    let story = &d.nodes[0];
    assert!(story.placed);
    assert_eq!(story.parent, Some(1));
    assert_eq!(story.text.as_deref(), Some("A²"));
    assert_eq!(story.fonts, ["Font"]);
    assert_eq!(story.glyphs.len(), 2);
    assert_eq!((story.glyphs[0].x, story.glyphs[0].y), (34., 44.));
    assert_eq!(story.glyphs[1].size, 20. * 0.583);
}

#[test]
fn malformed_data_fails_locally() {
    assert!(parse(&b"u\n".repeat(221), true, &[]).is_err());
    assert!(parse(b"%AI5_BeginRaster\n", true, &[]).is_err());
    let invalid=b"%!PS\n/AI11TextDocument : /ASCII85Decode ,\n%uuuuu~>\n%AI5_BeginLayer\n1 1 1 Lb\n0 /StoryIndex ,\nNaN 5 m\nInfinity 1 L\nS\nLB";
    let d = parse(invalid, true, &[]).unwrap();
    assert_eq!(d.warnings.len(), 1);
    assert!(d.coords.is_empty());
    let oversized=b"%!PS\r%AI5_BeginRaster\r/DeviceRGB XN\r[ 1 0 0 1 0 0 ] 18446744073709551615 2 0 Xh\r%%BeginData: 6\rXI\n123456%%EndData\r%AI5_EndRaster";
    let d = parse(oversized, false, &[]).unwrap();
    assert!(d.images.iter().all(|&i| d.nodes[i].pixel.is_none()));
}
