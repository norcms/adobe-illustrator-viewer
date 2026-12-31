import CoreGraphics
import CoreText
import Foundation
import ImageIO

struct Artboard: Decodable {
    let name: String, x: Double, y: Double, w: Double, h: Double, selected: Bool
}
private struct GlyphInfo: Decodable {
    let x: Double, y: Double, angle: Double, size: Double, font: String, ch: String
}
struct LayerItem: Decodable {
    let id: Int, kind: String, name: String, children: [Int], parent: Int?
    let visible: Bool, locked: Bool, bounds: [Double]?, color: String?, text: String?
    let guide: Bool, unpainted: Bool, linked: Bool
    let fill: String?, stroke: String?, hint: String?
    fileprivate let overprintK: Double?, glyphs: [GlyphInfo], fonts: [String]
    enum CodingKeys: String, CodingKey {
        case id
        case kind = "type"
        case name, children, parent, visible, locked
        case bounds = "box"
        case color, text
        case guide, unpainted, linked, overprintK, glyphs, fonts, fill, stroke, hint
    }
}
private struct Graph: Decodable {
    let nodes: [LayerItem], boards: [Artboard], root: LayerItem, warnings: [String], colorMode: String?
}
private let srgb = CGColorSpace(name: CGColorSpace.sRGB)!
private let rgba = CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue
private func engineError() -> ReadFailure {
    let data = UnsafeBufferPointer(start: ifv_error(), count: ifv_error_len())
    let msg = String(decoding: data, as: UTF8.self)
    return ReadFailure(msg.isEmpty ? "無法讀取圖稿。" : msg)
}

private final class RustScene {
    let ptr: OpaquePointer
    init(_ native: Data) throws {
        let palette =
            Bundle.main.url(forResource: "print", withExtension: "rgb").flatMap { try? Data(contentsOf: $0) } ?? Data()
        guard
            let scene = native.withUnsafeBytes({ bytes in
                palette.withUnsafeBytes { ifv_open(bytes.baseAddress, bytes.count, $0.baseAddress, $0.count, 1) }
            })
        else { throw engineError() }
        ptr = scene
    }
    deinit { ifv_close(ptr) }
    func metadata() throws -> Graph {
        guard let start = ifv_json(ptr), ifv_json_len(ptr) > 0 else { throw engineError() }
        let data = Data(
            bytesNoCopy: UnsafeMutableRawPointer(mutating: start), count: ifv_json_len(ptr), deallocator: .none)
        return try JSONDecoder().decode(Graph.self, from: data)
    }
    func add(_ img: CGImage, _ id: Int, _ lock: NSLock) -> Bool {
        let w = img.width
        let h = img.height
        guard w > 0, h > 0, w <= 8192, h <= 8192, w * h <= 16_777_216,
            let ctx = CGContext(
                data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 4 * w, space: srgb, bitmapInfo: rgba)
        else { return false }
        ctx.draw(img, in: CGRect(x: 0, y: 0, width: w, height: h))
        lock.lock()
        defer { lock.unlock() }
        return ifv_asset(ptr, id, UInt32(w), UInt32(h), ctx.data, 4 * w * h, 2) != 0
    }
    // The shared engine resolves packaged fonts directly. Core Text supplies
    // missing outlines without registering any document font on the system.
    func loadFonts(_ file: Artwork, _ names: [String], _ nodes: [LayerItem]) -> Int {
        let index = file.info["fontIndex"] as? [String: Int] ?? [:]
        var total = 0
        for name in names {
            guard let id = index[name], total < 128 * 1024 * 1024,
                let bytes = try? Data(contentsOf: file.fonts[id], options: .mappedIfSafe)
            else { continue }
            total += bytes.count
            _ = Data(name.utf8).withUnsafeBytes { key in
                bytes.withUnsafeBytes { ifv_font(ptr, key.baseAddress, key.count, $0.baseAddress, $0.count) }
            }
        }
        var substituted = 0
        for item in nodes where item.kind == "text" {
            for (i, g) in item.glyphs.enumerated() where ifv_outline(ptr, item.id, i, nil, 0) == 0 {
                guard g.size.isFinite, g.size > 0, g.size <= 10_000, !g.ch.isEmpty else { continue }
                let face = CTFontCreateWithName(
                    (g.font.isEmpty ? "PingFangHK-Regular" : g.font) as CFString, g.size, nil)
                let font = CTFontCreateForString(face, g.ch as CFString, CFRange(location: 0, length: g.ch.utf16.count))
                if (CTFontCopyPostScriptName(font) as String) != g.font { substituted += 1 }
                let line = CTLineCreateWithAttributedString(
                    NSAttributedString(string: g.ch, attributes: [.init(kCTFontAttributeName as String): font]))
                var coords: [Float] = []
                for run in CTLineGetGlyphRuns(line) as! [CTRun] {
                    for k in 0..<CTRunGetGlyphCount(run) {
                        var glyph = CGGlyph()
                        var pos = CGPoint.zero
                        CTRunGetGlyphs(run, CFRange(location: k, length: 1), &glyph)
                        CTRunGetPositions(run, CFRange(location: k, length: 1), &pos)
                        var transform = CGAffineTransform(translationX: g.x, y: g.y).rotated(by: g.angle).translatedBy(
                            x: pos.x, y: pos.y)
                        guard let path = CTFontCreatePathForGlyph(font, glyph, &transform) else { continue }
                        path.applyWithBlock { ptr in
                            let e = ptr.pointee
                            let count: Int
                            switch e.type {
                            case .moveToPoint:
                                coords.append(0)
                                count = 1
                            case .addLineToPoint:
                                coords.append(1)
                                count = 1
                            case .addCurveToPoint:
                                coords.append(2)
                                count = 3
                            case .addQuadCurveToPoint:
                                coords.append(4)
                                count = 2
                            case .closeSubpath:
                                coords.append(3)
                                count = 0
                            @unknown default: return
                            }
                            for n in 0..<count {
                                coords.append(Float(e.points[n].x))
                                coords.append(Float(e.points[n].y))
                            }
                        }
                    }
                }
                _ = coords.withUnsafeBufferPointer { ifv_outline(ptr, item.id, i, $0.baseAddress, $0.count) }
            }
        }
        return substituted
    }
}

final class NativeDocument {
    let url: URL, boards: [Artboard], nodes: [LayerItem], roots: [Int], fonts: [String]
    let engine: String, colorMode: String, linkCount: Int, hasPDF: Bool
    private let notes: [String]
    private let state = NSLock()
    private var pending: Artwork?, matched = 0, finished = false
    var linkedCount: Int { state.withLock { matched } }
    var warnings: [String] {
        state.withLock {
            finished && matched < linkCount ? notes + ["部分圖片未能配對，請檢查圖稿旁的 Links 資料夾。"] : notes
        }
    }
    private let core: RustScene?, pdfFile: CGPDFDocument?, thumbnail: CGImage?
    private let lock = NSLock()
    private var lastHidden: Set<Int>?, lastSolo: Int?

    init(url: URL, deferLinks: Bool = false, progress: @escaping (String) -> Void) throws {
        self.url = url
        progress("讀取檔案結構…")
        let file = try Artwork(url: url)
        var scene: RustScene?
        var graph: Graph?
        var notes = [String]()
        if let input = file.native {
            progress("解壓及解析畫板與圖層…")
            do {
                let candidate = try RustScene(input)
                let metadata = try candidate.metadata()
                if !metadata.boards.isEmpty && !metadata.nodes.isEmpty {
                    scene = candidate
                    graph = metadata
                }
            } catch {
                if file.pdf == nil && file.thumbnail == nil { throw error }
                notes.append(error.localizedDescription)
            }
            file.native = nil
        }
        let pages = (file.info["pages"] as? [[Double]] ?? []).enumerated().compactMap { index, rect -> Artboard? in
            guard rect.count == 2, rect.allSatisfy({ $0.isFinite && $0 > 0 }) else { return nil }
            return Artboard(name: "第 \(index+1) 頁", x: 0, y: rect[1], w: rect[0], h: rect[1], selected: false)
        }
        let preview: CGImage? = file.thumbnail.flatMap { data in
            guard scene == nil, pages.isEmpty, let src = CGImageSourceCreateWithData(data as CFData, nil) else {
                return nil
            }
            return CGImageSourceCreateThumbnailAtIndex(
                src, 0,
                [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceThumbnailMaxPixelSize: 4096]
                    as CFDictionary)
        }
        core = scene
        thumbnail = preview
        pdfFile = file.pdf
        if let graph, let scene {
            boards = graph.boards
            nodes = graph.nodes
            roots = graph.root.children
            notes += graph.warnings
            colorMode = graph.colorMode ?? "RGB"
            engine = "Rust · 向量"
            fonts = Set(nodes.flatMap(\.fonts)).sorted()
            if !fonts.isEmpty {
                progress("建立字形輪廓…")
                let substitutions = scene.loadFonts(file, fonts, nodes)
                if substitutions > 0 { notes.append("\(substitutions) 個字形使用替代字體。") }
            }
            let links = nodes.filter(\.linked)
            linkCount = links.count
            if !links.isEmpty { pending = file }
        } else {
            if !pages.isEmpty {
                boards = pages
                engine = "PDF 預覽"
            } else if let preview {
                boards = [
                    Artboard(
                        name: "內嵌縮圖", x: 0, y: Double(preview.height), w: Double(preview.width),
                        h: Double(preview.height), selected: true)
                ]
                engine = "內嵌縮圖"
            } else {
                throw ReadFailure("找不到可顯示的畫板或頁面。")
            }
            let layers = (file.info["pdfLayers"] as? [String]) ?? []
            if !layers.isEmpty { notes.append("PDF 圖層名稱　" + layers.joined(separator: "、")) }
            colorMode = "預覽"
            nodes = []
            roots = []
            fonts = []
            linkCount = 0
        }
        hasPDF =
            file.pdf != nil && boards.count == pages.count
            && zip(boards, pages).allSatisfy { abs($0.w - $1.w) < 2 && abs($0.h - $1.h) < 2 }
        self.notes = notes
        if !deferLinks {
            loadLinks(keepGoing: { true }, progress: { done, total in progress("配對連結圖片  \(done) / \(total)") })
        }
    }

    // Only the small copy into the engine is serialized with drawing. Decode
    // up to three links in parallel, reserving the worst-case pixel cost before
    // each batch. A superseded document stops scheduling work at the next batch.
    func loadLinks(keepGoing: () -> Bool, progress: (Int, Int) -> Void) {
        let file = state.withLock {
            let result = pending
            pending = nil
            return result
        }
        guard let file, let core else { return }
        let grouped = Dictionary(grouping: nodes.filter(\.linked), by: \.name)
        let targets = nodes.filter { ($0.overprintK ?? 0) > 0 && ($0.overprintK ?? 0) < 1 }
        let first = boards.first(where: \.selected) ?? boards[0]
        var budget = 95_000_000
        var inkBudget = 22_000_000
        var checks = 250_000
        var done = 0
        struct Request { let name: String, items: [LayerItem], size: Int, ink: Bool, priority: Bool }
        var jobs = [Request]()
        for name in grouped.keys.sorted() {
            guard let items = grouped[name] else { continue }
            var extent = 1.0
            var needsInk = false
            var priority = false
            for item in items {
                guard let b = item.bounds else { continue }
                extent = max(extent, b[2] - b[0], b[3] - b[1])
                if first.x < b[2], first.y > b[1], first.x + first.w > b[0], first.y - first.h < b[3] {
                    priority = true
                }
                for p in targets {
                    if checks <= 0 || needsInk { break }
                    checks -= 1
                    if let r = p.bounds, item.id < p.id, b[0] < r[2], b[1] < r[3], b[2] > r[0], b[3] > r[1] {
                        needsInk = true
                    }
                }
            }
            let cap = linkCount > 16 ? max(2048, ceil(extent * 1.1)) : 3200
            let size = Int(max(512, min(3200, cap, ceil(extent * 2.6))))
            jobs.append(Request(name: name, items: items, size: size, ink: needsInk, priority: priority))
        }
        jobs.sort { $0.priority && !$1.priority }
        let workers = ProcessInfo.processInfo.physicalMemory >= 12 * 1024 * 1024 * 1024 ? 3 : 2
        var cursor = 0
        while cursor < jobs.count && budget >= 128 * 128 && keepGoing() {
            var batch = [Request]()
            while cursor < jobs.count && batch.count < workers {
                let job = jobs[cursor]
                if !batch.isEmpty && budget < job.size * job.size { break }
                let size = min(job.size, Int(sqrt(Double(budget))))
                let ink = job.ink && size * size <= inkBudget
                batch.append(Request(name: job.name, items: job.items, size: size, ink: ink, priority: job.priority))
                budget -= size * size
                if ink { inkBudget -= size * size }
                cursor += 1
            }
            let tasks = batch
            DispatchQueue.concurrentPerform(iterations: tasks.count) { idx in
                let task = tasks[idx]
                autoreleasepool {
                    var used = 0
                    var inks = 0
                    var success = 0
                    defer {
                        state.withLock {
                            budget += task.size * task.size - used
                            if task.ink { inkBudget += task.size * task.size - inks }
                            matched += success
                            done += task.items.count
                        }
                    }
                    guard let id = task.items.first?.id,
                        let img = file.linkImage(task.name, pixels: task.size), core.add(img, id, lock)
                    else { return }
                    used = img.width * img.height
                    if task.ink, let data = file.inkData(task.name, pixels: min(1800, task.size)), data.count > 8 {
                        data.withUnsafeBytes { raw in
                            let w = raw.loadUnaligned(as: UInt32.self)
                            let h = raw.loadUnaligned(fromByteOffset: 4, as: UInt32.self)
                            lock.withLock {
                                if ifv_asset(core.ptr, id, w, h, raw.baseAddress!.advanced(by: 8), raw.count - 8, 1)
                                    == 1
                                {
                                    inks = Int(w) * Int(h)
                                }
                            }
                        }
                    }
                    success = 1
                    lock.withLock {
                        for item in task.items.dropFirst() where ifv_clone_asset(core.ptr, item.id, id) == 1 {
                            success += 1
                        }
                    }
                }
            }
            progress(done, linkCount)
        }
        state.withLock { finished = true }
    }

    private func setVisibility(_ scene: RustScene, _ hidden: Set<Int>, _ solo: Int?) {
        if lastHidden == hidden && lastSolo == solo { return }
        var bits = [UInt8](repeating: 0, count: nodes.count)
        for i in hidden where bits.indices.contains(i) { bits[i] = 1 }
        _ = bits.withUnsafeBytes { ifv_visibility(scene.ptr, $0.baseAddress, $0.count, Int32(solo ?? -1)) }
        lastHidden = hidden
        lastSolo = solo
    }
    func hitTest(board: Int, x: Double, y: Double, hidden: Set<Int>, solo: Int?) -> Int? {
        guard let core, boards.indices.contains(board) else { return nil }
        lock.lock()
        defer { lock.unlock() }
        setVisibility(core, hidden, solo)
        let i = ifv_hit(core.ptr, board, x, y)
        return i < 0 ? nil : Int(i)
    }
    func render(
        board: Int, x: Double, y: Double, scale: Double, width: Int, height: Int, hidden: Set<Int>, solo: Int?,
        pdf: Bool
    ) throws -> CGImage {
        guard boards.indices.contains(board), width > 0, height > 0, width <= 16384, height <= 16384,
            width * height <= 16_777_216,
            x.isFinite, y.isFinite, scale.isFinite, scale > 0
        else { throw ReadFailure("預覽尺寸不適用。") }
        lock.lock()
        defer { lock.unlock() }
        if let core, !pdf || !hasPDF {
            setVisibility(core, hidden, solo)
            guard let frame = ifv_render(core.ptr, board, x, y, scale, UInt32(width), UInt32(height)),
                let provider = CGDataProvider(data: Data(bytes: frame, count: 4 * width * height) as CFData),
                let img = CGImage(
                    width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: 4 * width,
                    space: srgb, bitmapInfo: CGBitmapInfo(rawValue: rgba), provider: provider, decode: nil,
                    shouldInterpolate: true, intent: .defaultIntent)
            else { throw engineError() }
            return img
        }
        guard
            let ctx = CGContext(
                data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4, space: srgb,
                bitmapInfo: rgba)
        else { throw ReadFailure("記憶體不足。") }
        ctx.setFillColor(gray: 1, alpha: 1)
        ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
        let b = boards[board]
        ctx.translateBy(x: -x * scale, y: Double(height) - (b.h - y) * scale)
        ctx.scaleBy(x: scale, y: scale)
        let rect = CGRect(x: 0, y: 0, width: b.w, height: b.h)
        if let page = pdfFile?.page(at: board + 1) {
            ctx.concatenate(page.getDrawingTransform(.cropBox, rect: rect, rotate: 0, preserveAspectRatio: true))
            ctx.drawPDFPage(page)
        } else if let thumbnail {
            ctx.draw(thumbnail, in: rect)
        }
        guard let img = ctx.makeImage() else { throw ReadFailure("未能繪製預覽。") }
        return img
    }
}
