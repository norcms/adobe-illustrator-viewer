// Programmatically constructed fixtures. These tests exercise the production
// CPU compositor, including pixel order, rather than comparing screenshots.
use ifv_engine::{art::Scene, color::TABLE};
const FIXTURE: &[u8] = include_bytes!("../../tests/multilayer.ai");
fn pixel(bytes: &[u8], width: usize, x: usize, y: usize) -> [u8; 4] {
    let start = (y * width + x) * 4;
    bytes[start..start + 4].try_into().unwrap()
}
fn open(body: &str, table: &[u8]) -> Scene {
    let content=format!("%!PS-Adobe-3.0\n%%BoundingBox: 0 0 100 100\n%AI9_ColorModel: 2\n%AI5_BeginLayer\n1 1 1 1 0 0 1 2 130 120 230 0 50 0 Lb\n{body}\nLB\n%AI5_EndLayer--\n%%EOF");
    Scene::open(content.as_bytes(), table, false).unwrap()
}
#[test]
fn tile_and_hierarchy() {
    let mut s = Scene::open(FIXTURE, &[], false).unwrap();
    let p = s.render(0, 0., 0., 2., 960, 600).unwrap();
    let crop = s.render(0, 310., 125., 2., 60, 30).unwrap();
    for y in 0..30 {
        for x in 0..60 {
            assert_eq!(pixel(&crop, 60, x, y), pixel(&p, 960, 620 + x, 250 + y))
        }
    }
    assert_eq!(pixel(&p, 960, 640, 280), [255, 140, 77, 255]);
    let picked = s.hit(0, 325., 140.).unwrap();
    assert_eq!(s.doc.nodes[picked].fill.as_deref(), Some("#ff8c4d"));
    let mut hidden: Vec<_> = s.doc.nodes.iter().map(|n| (!n.visible) as u8).collect();
    hidden[s.doc.layers[1]] = 1;
    assert!(s.visibility(&hidden, None));
    assert_eq!(
        pixel(&s.render(0, 0., 0., 1., 480, 300).unwrap(), 480, 325, 140),
        [38, 46, 82, 255]
    );
    hidden[s.doc.layers[1]] = 0;
    assert!(s.visibility(&hidden, Some(picked)));
    let isolated = s.render(0, 0., 0., 1., 480, 300).unwrap();
    assert_eq!(pixel(&isolated, 480, 10, 10), [0; 4]);
    assert_eq!(s.hit(0, 10., 10.), None);
    assert_eq!(pixel(&isolated, 480, 325, 140), [255, 140, 77, 255]);
    assert!(!s.visibility(&[], None));
    assert!(s.render(0, 0., 0., 1., 16384, 16384).is_none());
    assert!(s.render(0, 0., 0., f64::NAN, 10, 10).is_none());
}
#[test]
fn normal_alpha_group_mixes_process_inks_once() {
    // Non-linear transfer curve distinguishes ink-space and RGB blending.
    let mut table = vec![0; TABLE];
    for (i, rgb) in table.chunks_exact_mut(3).enumerate() {
        let c = (i / 17usize.pow(3)) as f64 / 16.;
        rgb.copy_from_slice(&[(255. * (1. - c * c)).round() as u8, 255, 255]);
    }
    let mut s = open(
        "1 0 0 0 k
0 0 m
100 0 L
100 100 L
0 100 L
f
u
0 0 0 0 k
20 20 m
80 20 L
80 80 L
20 80 L
f
35 35 m
65 35 L
65 65 L
35 65 L
f
U
0 0.5 0 0 0 Xy",
        &table,
    );
    let p = s.render(0, 0., 0., 1., 100, 100).unwrap();
    assert_eq!(pixel(&p, 100, 2, 2), [0, 255, 255, 255]);
    let light = pixel(&p, 100, 25, 25);
    assert_eq!(light, pixel(&p, 100, 55, 55));
    assert!(light[0] >= 190 && light[0] <= 192);
}
#[test]
fn crop_mask_and_hit_test_agree() {
    let mut s = open(
        "q
0 g
0 0 m
100 0 L
100 100 L
0 100 L
f
10 10 m
90 10 L
90 90 L
W
n
Q",
        &[],
    );
    let p = s.render(0, 0., 0., 1., 100, 100).unwrap();
    assert_eq!(pixel(&p, 100, 20, 20), [255; 4]);
    assert_eq!(s.hit(0, 20., 20.), None);
    assert_eq!(pixel(&p, 100, 80, 80), [0, 0, 0, 255]);
    assert!(s.hit(0, 80., 80.).is_some());
}
#[test]
fn changed_link_invalidates_minified_preview() {
    let mut s = open(
        "%AI5_BeginPlace
%%FileType: 0
[1 0 0 1 0 0] 0 0 100 100 4 4 0
(photo.eps)
%AI5_EndPlace",
        &[],
    );
    let id = s.doc.images[0];
    for color in [[200, 10, 21, 255], [24, 99, 9, 255]] {
        assert!(s.asset(id, 256, 256, &color.repeat(256 * 256), 0));
        let frame = s.render(0, 0., 0., 0.5, 50, 50).unwrap();
        assert_eq!(pixel(&frame, 50, 10, 10), color);
    }
    assert!(!s.asset(id, 16, 16, &[0, 0], 0));
}
