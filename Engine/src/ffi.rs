//! Private C ABI for the Swift and WASM hosts. A handle has exactly one owner,
//! with serialized access. Borrowed JSON and frame pointers expire at the next
//! render or close. Only ifv_alloc buffers may be passed to ifv_free.
use crate::art::Scene;
use std::{
    cell::RefCell,
    panic::{catch_unwind, AssertUnwindSafe},
    ptr, slice,
    sync::Arc,
};
pub struct Handle {
    scene: Scene,
    json: Vec<u8>,
    frame: Vec<u8>,
}
thread_local! {static ERROR:RefCell<String>=const{RefCell::new(String::new())};}
fn fail(e: &str) {
    ERROR.with(|s| s.replace(e.into()));
}
#[no_mangle]
pub extern "C" fn ifv_error() -> *const u8 {
    ERROR.with(|s| s.borrow().as_ptr())
}
#[no_mangle]
pub extern "C" fn ifv_error_len() -> usize {
    ERROR.with(|s| s.borrow().len())
}
#[no_mangle]
pub extern "C" fn ifv_alloc(len: usize) -> *mut u8 {
    if len == 0 || len > crate::decode::LIMIT {
        return ptr::null_mut();
    }
    let mut bytes = Vec::new();
    if bytes.try_reserve_exact(len).is_err() {
        return ptr::null_mut();
    }
    bytes.resize(len, 0u8);
    Box::into_raw(bytes.into_boxed_slice()).cast()
}
#[no_mangle]
pub unsafe extern "C" fn ifv_free(p: *mut u8, len: usize) {
    if !p.is_null() {
        drop(Box::from_raw(ptr::slice_from_raw_parts_mut(p, len)))
    }
}
unsafe fn bytes<'a>(p: *const u8, n: usize) -> &'a [u8] {
    if p.is_null() || n == 0 || n > crate::decode::LIMIT {
        &[]
    } else {
        slice::from_raw_parts(p, n)
    }
}
#[no_mangle]
pub unsafe extern "C" fn ifv_open(
    input: *const u8,
    len: usize,
    table: *const u8,
    n: usize,
    guides: i32,
) -> *mut Handle {
    fail("");
    let palette = if n == crate::color::TABLE {
        bytes(table, n)
    } else {
        &[]
    };
    match catch_unwind(|| Scene::open(bytes(input, len), palette, guides != 0)) {
        Ok(Ok(scene)) => Box::into_raw(Box::new(Handle {
            scene,
            json: Vec::new(),
            frame: Vec::new(),
        })),
        Ok(Err(e)) => {
            fail(&e);
            ptr::null_mut()
        }
        Err(_) => {
            fail("原生資料無法讀取。");
            ptr::null_mut()
        }
    }
}
#[no_mangle]
pub unsafe extern "C" fn ifv_close(h: *mut Handle) {
    if !h.is_null() {
        drop(Box::from_raw(h))
    }
}
#[no_mangle]
pub extern "C" fn ifv_json(h: &mut Handle) -> *const u8 {
    if h.json.is_empty() {
        h.json = serde_json::to_vec(&h.scene.doc).unwrap_or_default()
    }
    h.json.as_ptr()
}
#[no_mangle]
pub extern "C" fn ifv_json_len(h: &Handle) -> usize {
    h.json.len()
}
#[no_mangle]
pub unsafe extern "C" fn ifv_asset(
    h: &mut Handle,
    id: usize,
    w: u32,
    height: u32,
    p: *const u8,
    n: usize,
    kind: u32,
) -> i32 {
    if h.scene.asset(id, w, height, bytes(p, n), kind) {
        1
    } else {
        fail("連結圖片格式或大小超出限制。");
        0
    }
}
#[no_mangle]
pub extern "C" fn ifv_clone_asset(h: &mut Handle, to: usize, from: usize) -> i32 {
    let s = &mut h.scene;
    if to >= s.doc.nodes.len() {
        return 0;
    }
    let Some(src) = s.images.get(&from).cloned() else {
        return 0;
    };
    if let Some(cache) = s.levels.get(&from).cloned() {
        s.levels.insert(to, cache);
    }
    if let Some(prev) = s.images.insert(to, src) {
        if Arc::strong_count(&prev) == 1 {
            s.used -= prev.data().len()
        }
    }
    if let Some(src) = s.inks.get(&from).cloned() {
        if let Some(prev) = s.inks.insert(to, src) {
            if Arc::strong_count(&prev) == 1 {
                s.used -= prev.bytes.len()
            }
        }
        s.dirty = true;
    }
    1
}
#[no_mangle]
pub unsafe extern "C" fn ifv_font(
    h: &mut Handle,
    name: *const u8,
    n: usize,
    p: *const u8,
    size: usize,
) -> usize {
    let Ok(name) = std::str::from_utf8(bytes(name, n)) else {
        return 0;
    };
    catch_unwind(AssertUnwindSafe(|| h.scene.font(name, bytes(p, size)))).unwrap_or(0)
}
#[no_mangle]
pub unsafe extern "C" fn ifv_outline(
    h: &mut Handle,
    id: usize,
    index: usize,
    p: *const f32,
    n: usize,
) -> i32 {
    if h.scene.letters.contains_key(&(id, index)) {
        return 1;
    }
    if p.is_null() || n == 0 || n > 1_000_000 {
        return 0;
    }
    if let Some(v) = crate::art::path(slice::from_raw_parts(p, n)) {
        h.scene.letters.insert((id, index), v);
        return 1;
    }
    0
}
#[no_mangle]
pub unsafe extern "C" fn ifv_visibility(h: &mut Handle, p: *const u8, n: usize, solo: i32) -> i32 {
    h.scene.visibility(bytes(p, n), usize::try_from(solo).ok()) as i32
}
#[no_mangle]
pub extern "C" fn ifv_hit(h: &Handle, board: usize, x: f64, y: f64) -> i32 {
    catch_unwind(|| h.scene.hit(board, x, y))
        .ok()
        .flatten()
        .map_or(-1, |i| i as i32)
}
#[no_mangle]
pub extern "C" fn ifv_render(
    h: &mut Handle,
    board: usize,
    x: f64,
    y: f64,
    scale: f64,
    w: u32,
    height: u32,
) -> *const u8 {
    h.json = Vec::new();
    match catch_unwind(AssertUnwindSafe(|| {
        h.scene.render(board, x, y, scale, w, height)
    })) {
        Ok(Some(frame)) => {
            h.frame = frame;
            h.frame.as_ptr()
        }
        _ => {
            fail("畫面大小超出限制或無法繪製。");
            ptr::null()
        }
    }
}
