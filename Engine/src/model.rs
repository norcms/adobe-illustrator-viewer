use serde::Serialize;
pub type Box4 = [f64; 4];
#[derive(Default, Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Doc {
    pub nodes: Vec<Node>,
    pub boards: Vec<Board>,
    pub root: Node,
    pub layers: Vec<usize>,
    pub stories: Vec<usize>,
    pub images: Vec<usize>,
    pub warnings: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color_mode: Option<String>,
    #[serde(skip)]
    pub coords: Vec<f32>,
}
#[derive(Default, Serialize, Debug)]
pub struct Board {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub name: String,
    pub selected: bool,
}
#[derive(Default, Serialize, Debug, Clone)]
pub struct Path {
    pub start: usize,
    pub end: usize,
}
#[derive(Default, Serialize, Debug, Clone)]
pub struct Gradient {
    pub start: Box4,
    pub stops: Vec<(f64, String)>,
}
#[derive(Default, Serialize, Debug)]
pub struct Pixel {
    pub width: usize,
    pub height: usize,
    pub stride: usize,
    pub mode: String,
    pub offset: usize,
    pub length: usize,
}
#[derive(Default, Serialize, Debug)]
pub struct Glyph {
    pub x: f64,
    pub y: f64,
    pub angle: f64,
    pub size: f64,
    pub ch: String,
    pub color: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stroke: Option<String>,
    pub weight: f64,
    pub font: String,
}
#[derive(Default, Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Node {
    pub id: usize,
    #[serde(rename = "type")]
    pub kind: String,
    pub name: String,
    pub children: Vec<usize>,
    pub visible: bool,
    pub original: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent: Option<usize>,
    #[serde(rename = "box")]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bounds: Option<Box4>,
    pub alpha: f64,
    pub locked: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
    #[serde(skip)]
    pub clip: Option<Path>,
    #[serde(skip)]
    pub clip_box: Option<Box4>,
    #[serde(skip)]
    pub path: Option<Path>,
    #[serde(skip)]
    pub complex: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fill: Option<String>,
    #[serde(skip)]
    pub fill_ink: Option<[f64; 4]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stroke: Option<String>,
    #[serde(skip)]
    pub width: f64,
    #[serde(skip)]
    pub cap: u8,
    #[serde(skip)]
    pub join: u8,
    #[serde(skip)]
    pub dash: Vec<f64>,
    #[serde(skip)]
    pub grad: Option<Gradient>,
    #[serde(skip)]
    pub stroke_grad: Option<Gradient>,
    #[serde(skip)]
    pub fill_rule: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub blend: Option<String>,
    pub knockout: bool,
    #[serde(skip)]
    pub isolated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub overprint_k: Option<f64>,
    pub guide: bool,
    pub unpainted: bool,
    #[serde(skip)]
    pub stroke_extent: f64,
    #[serde(skip)]
    pub covered_by: Option<usize>,
    #[serde(skip)]
    pub fine_run: bool,
    pub linked: bool,
    #[serde(skip)]
    pub matrix: Option<[f64; 6]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pixel: Option<Pixel>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    pub fonts: Vec<String>,
    pub glyphs: Vec<Glyph>,
    #[serde(skip)]
    pub incomplete: bool,
    #[serde(skip)]
    pub placed: bool,
}
