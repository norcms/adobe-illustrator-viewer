//! Native half of tests/bench-parse.cjs. Only time building the in-memory
//! document. Validate the product outside the timer, once per run.
use ifv_engine::{model::Doc, parse::parse};
use serde_json::{json, Value};
use std::{env, fs, hint::black_box, time::Instant};

fn stats(d: &Doc) -> Value {
    let count =
        |check: fn(&ifv_engine::model::Node) -> bool| d.nodes.iter().filter(|n| check(n)).count();
    json!({
        "boards":d.boards.len(),
        "layers":d.layers.len(),
        "roots":d.root.children.len(),
        "nodes":d.nodes.len(),
        "paths":count(|n|n.path.is_some()),
        "clips":count(|n|n.clip.is_some()),
        "coordinates":d.coords.len(),
        "placements":count(|n|n.linked),
        "images":d.images.len(),
        "pixelBytes":d.nodes.iter().filter_map(|n|n.pixel.as_ref()).map(|p|p.length).sum::<usize>(),
        "stories":d.stories.len(),
        "glyphs":d.nodes.iter().map(|n|n.glyphs.len()).sum::<usize>(),
        "covered":count(|n|n.covered_by.is_some()),
        "fineRuns":count(|n|n.fine_run),
        "warnings":d.warnings.len()
    })
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = env::args_os().skip(1);
    let file = args.next().ok_or("expected a decoded input file")?;
    let runs: usize = args
        .next()
        .ok_or("expected a warm iteration count")?
        .to_string_lossy()
        .parse()?;
    if !(3..=51).contains(&runs) {
        return Err("choose 3 to 51 runs".into());
    }
    let input = fs::read(file)?;
    let table = if let Some(path) = args.next() {
        let bytes = fs::read(path)?;
        if bytes.len() != 17usize.pow(4) * 3 {
            return Err("invalid CMYK grid length".into());
        }
        bytes
    } else {
        vec![]
    };
    let mut reference = Value::Null;
    let mut times = Vec::new();
    for _ in 0..=runs {
        let start = Instant::now();
        let d = black_box(parse(black_box(&input), true, black_box(&table))?);
        times.push(start.elapsed().as_secs_f64() * 1000.);
        let current = stats(&d);
        if reference.is_null() {
            reference = current
        } else if reference != current {
            return Err("unstable Rust document".into());
        }
    }
    println!("{}", json!({"times":times,"stats":reference}));
    Ok(())
}
