import CoreGraphics
// Command-line verification with the same app resources and Rust library.
// Only compiled by ./Native/build.sh --test. All output stays local.
import Foundation
import ImageIO
import UniformTypeIdentifiers

private func clockMS() -> Double { Double(DispatchTime.now().uptimeNanoseconds) / 1e6 }
private func png(_ image: CGImage, _ url: URL) throws {
    guard let sink = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil) else {
        throw ReadFailure("Cannot open output")
    }
    CGImageDestinationAddImage(sink, image, nil)
    if !CGImageDestinationFinalize(sink) { throw ReadFailure("Cannot save PNG") }
}

@main struct Bench {
    static func main() {
        do { try run() } catch {
            fputs(error.localizedDescription + "\n", stderr)
            exit(1)
        }
    }
    static func run() throws {
        let args = CommandLine.arguments
        guard args.count == 3 else { throw ReadFailure("Usage: IllustratorFileViewer INPUT OUTPUT_DIRECTORY") }
        let folder = URL(fileURLWithPath: args[2], isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let start = clockMS()
        let d = try NativeDocument(url: URL(fileURLWithPath: args[1])) { _ in }
        let openMS = clockMS() - start
        let hidden = Set(d.nodes.filter { !$0.visible }.map(\.id))
        let pageOnly = ProcessInfo.processInfo.environment["IFV_FIRST_ONLY"] != nil
        var rows = [[String: Any]]()
        for (i, b) in d.boards.enumerated() {
            if pageOnly && i > 0 { break }
            guard (1...16384).contains(b.w), (1...16384).contains(b.h) else { throw ReadFailure("Page too large") }
            try autoreleasepool {
                let t = clockMS()
                let frame = try d.render(
                    board: i, x: 0, y: 0, scale: 1, width: Int(b.w.rounded()), height: Int(b.h.rounded()),
                    hidden: hidden, solo: nil, pdf: false)
                let elapsed = clockMS() - t
                rows.append(["board": i + 1, "renderMS": elapsed, "width": frame.width, "height": frame.height])
                if !pageOnly { try png(frame, folder.appendingPathComponent(String(format: "%02d.png", i + 1))) }
            }
        }
        if let top = d.nodes.last(where: { $0.kind == "layer" && $0.visible }), let b = d.boards.first, !pageOnly {
            let size = min(1, 300 / max(b.w, b.h))
            for isolate in [false, true] {
                let frame = try d.render(
                    board: 0, x: 0, y: 0, scale: size, width: max(1, Int(b.w * size)), height: max(1, Int(b.h * size)),
                    hidden: isolate ? hidden : hidden.union([top.id]), solo: isolate ? top.id : nil, pdf: false)
                try png(frame, folder.appendingPathComponent(isolate ? "solo.png" : "hidden.png"))
            }
            _ = d.hitTest(board: 0, x: b.w / 2, y: b.h / 2, hidden: hidden, solo: nil)
        }
        let result: [String: Any] = [
            "openMS": openMS, "artboards": rows, "nodes": d.nodes.count, "boards": d.boards.count,
            "linked": d.linkCount, "paired": d.linkedCount,
            "engine": d.engine, "warnings": d.warnings, "fonts": d.fonts.count,
            "layers": d.nodes.filter { $0.kind == "layer" }.count,
            "stories": d.nodes.filter { $0.kind == "text" }.count,
        ]
        let data = try JSONSerialization.data(withJSONObject: result, options: [.sortedKeys])
        try data.write(to: folder.appendingPathComponent("info.json"))
        print(String(decoding: data, as: UTF8.self))
    }
}
