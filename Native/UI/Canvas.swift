import AppKit
import MetalKit

/// A requested tile in board-local points, with a backing-pixel resolution.
struct PreviewTile: Equatable {
    let x: Double, y: Double, scale: Double
    let width: Int, height: Int
    var rect: CGRect {
        CGRect(x: x, y: y, width: Double(width) / scale, height: Double(height) / scale)
    }
}

private struct CachedTile {
    let rect: CGRect
    let image: CGImage
    let texture: MTLTexture?
}

/// Keep the last full-board image and a higher resolution viewport on the GPU.
/// Gestures change only vertex positions. Rust rerasterizes after the gesture settles.
private final class MetalPreview {
    let surface = CAMetalLayer()
    let device: MTLDevice
    private let queue: MTLCommandQueue
    private let pipeline: MTLRenderPipelineState
    private let loader: MTKTextureLoader
    #if UI_SMOKE
    private(set) var snapshot: CGImage?
    #endif
    private static let source = """
    #include <metal_stdlib>
    using namespace metal;
    struct Out { float4 position [[position]]; float2 uv; };
    vertex Out paperVertex(uint i [[vertex_id]], constant float4 &r [[buffer(0)]]) {
        float2 uv = float2(i & 1, i >> 1);
        float2 pos = (r.xy + uv * r.zw) * float2(2,-2) + float2(-1,1);
        Out o;
        o.position = float4(pos, 0, 1);
        o.uv = uv;
        return o;
    }
    fragment float4 samplePaper(Out in [[stage_in]], texture2d<float> paper [[texture(0)]]) {
        constexpr sampler s(coord::normalized, address::clamp_to_edge, filter::linear);
        float4 c = paper.sample(s, in.uv);
        return float4(c.rgb + 0.76 * (1.0 - c.a), 1.0);
    }
    """
    init?() {
        guard let gpu = MTLCreateSystemDefaultDevice(), let queue = gpu.makeCommandQueue(),
              let lib = try? gpu.makeLibrary(source: Self.source, options: nil) else { return nil }
        let desc = MTLRenderPipelineDescriptor()
        desc.vertexFunction = lib.makeFunction(name: "paperVertex")
        desc.fragmentFunction = lib.makeFunction(name: "samplePaper")
        desc.colorAttachments[0].pixelFormat = .bgra8Unorm
        guard let pipeline = try? gpu.makeRenderPipelineState(descriptor: desc) else { return nil }
        self.device = gpu
        self.queue = queue
        self.pipeline = pipeline
        loader = MTKTextureLoader(device: gpu)
        surface.device = gpu
        surface.pixelFormat = .bgra8Unorm
        surface.colorspace = CGColorSpace(name: CGColorSpace.sRGB)
        #if UI_SMOKE
        surface.framebufferOnly = false
        #else
        surface.framebufferOnly = true
        #endif
        surface.isOpaque = true
        surface.allowsNextDrawableTimeout = true
        surface.maximumDrawableCount = 3
    }
    func upload(_ image: CGImage) -> MTLTexture? {
        try? loader.newTexture(cgImage: image, options: [
            .SRGB: false,
            .origin: MTKTextureLoader.Origin.topLeft,
            .textureUsage: NSNumber(value: MTLTextureUsage.shaderRead.rawValue)
        ])
    }
    func present(_ tiles: [(CGRect, MTLTexture)], size: CGSize, scale: CGFloat) -> Bool {
        guard size.width > 0, size.height > 0, !tiles.isEmpty else { return false }
        let pixels = CGSize(width: (size.width * scale).rounded(), height: (size.height * scale).rounded())
        if surface.drawableSize != pixels { surface.drawableSize = pixels }
        guard let drawable = surface.nextDrawable(), let commands = queue.makeCommandBuffer() else { return false }
        let pass = MTLRenderPassDescriptor()
        pass.colorAttachments[0].texture = drawable.texture
        pass.colorAttachments[0].loadAction = .clear
        pass.colorAttachments[0].storeAction = .store
        pass.colorAttachments[0].clearColor = MTLClearColor(red: 0.096, green: 0.098, blue: 0.115, alpha: 1)
        guard let encoder = commands.makeRenderCommandEncoder(descriptor: pass) else { return false }
        encoder.setRenderPipelineState(pipeline)
        for (rect, texture) in tiles {
            var quad = SIMD4<Float>(Float(rect.minX / size.width), Float(rect.minY / size.height),
                                    Float(rect.width / size.width), Float(rect.height / size.height))
            encoder.setVertexBytes(&quad, length: MemoryLayout.size(ofValue: quad), index: 0)
            encoder.setFragmentTexture(texture, index: 0)
            encoder.drawPrimitives(type: .triangleStrip, vertexStart: 0, vertexCount: 4)
        }
        encoder.endEncoding()
        #if UI_SMOKE
        // AppKit's cacheDisplay excludes CAMetalLayer. Read the actual drawable
        // for test snapshots only. Normal interaction never waits on a GPU fence.
        let w = drawable.texture.width, h = drawable.texture.height
        let pitch = ((4 * w + 255) / 256) * 256
        guard let readback = device.makeBuffer(length: pitch * h, options: .storageModeShared),
              let blit = commands.makeBlitCommandEncoder() else { return false }
        blit.copy(from: drawable.texture, sourceSlice: 0, sourceLevel: 0, sourceOrigin: .init(x: 0, y: 0, z: 0),
                  sourceSize: .init(width: w, height: h, depth: 1), to: readback, destinationOffset: 0,
                  destinationBytesPerRow: pitch, destinationBytesPerImage: pitch * h)
        blit.endEncoding()
        #endif
        commands.present(drawable)
        commands.commit()
        #if UI_SMOKE
        commands.waitUntilCompleted()
        guard commands.status == .completed,
              let source = CGDataProvider(data: Data(bytes: readback.contents(), count: pitch * h) as CFData),
              let space = CGColorSpace(name: CGColorSpace.sRGB) else { return false }
        let flags = CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.premultipliedFirst.rawValue
        snapshot = CGImage(width: w, height: h, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: pitch,
                           space: space, bitmapInfo: .init(rawValue: flags), provider: source, decode: nil,
                           shouldInterpolate: true, intent: .defaultIntent)
        #endif
        return true
    }
}

final class PaperView: Panel {
    var onTile: ((PreviewTile) -> Void)?
    var onScale: ((Double) -> Void)?
    var onPick: ((CGPoint) -> Void)?
    var onStep: ((Int) -> Void)?
    var onEscape: (() -> Void)?
    private let metal = MetalPreview()
    private var gpuActive = false
    var rendererName: String { gpuActive ? "Metal" : "Core Graphics" }
    private let canvas = Panel(.clear)
    private let marker = Panel(.clear)
    private let spinner = NSProgressIndicator()
    private var page = CGRect.zero
    private var focus = CGPoint.zero
    private var requested: PreviewTile?
    private var background: CachedTile?
    private var detail: CachedTile?
    private var pending: DispatchWorkItem?
    private var fitting = true
    private var scale = 1.0
    private var previous = CGSize.zero
    private var down: CGPoint?
    private var previousFocus = CGPoint.zero
    private var dragged = false
    private var low = 0.01
    private var high = 64.0
    var useGPU = true {
        didSet {
            guard useGPU != oldValue else { return }
            background = background.map { cached($0.rect, $0.image) }
            detail = detail.map { cached($0.rect, $0.image) }
            redraw()
        }
    }
    var selection: CGRect? { didSet { updateMarker() } }
    private var backing: CGFloat { window?.backingScaleFactor ?? 2 }
    private var midpoint: CGPoint { CGPoint(x: bounds.midX, y: bounds.midY) }

    override init(frame: NSRect) {
        super.init(frame: frame)
        tint(Ink.desk)
        layer?.masksToBounds = true
        if let metal {
            canvas.layer?.addSublayer(metal.surface)
            addSubview(canvas)
        }
        addSubview(marker)
        marker.isHidden = true
        marker.layer?.borderColor = NSColor(srgbRed: 0.42, green: 0.32, blue: 1, alpha: 1).cgColor
        marker.layer?.borderWidth = 1.5
        marker.layer?.shadowColor = NSColor.white.cgColor
        marker.layer?.shadowOpacity = 1
        marker.layer?.shadowRadius = 1
        marker.layer?.shadowOffset = .zero
        spinner.style = .spinning
        spinner.controlSize = .small
        spinner.isDisplayedWhenStopped = false
        addSubview(spinner)
        setAccessibilityLabel("圖稿預覽")
    }
    required init?(coder: NSCoder) { fatalError() }
    override var acceptsFirstResponder: Bool { true }
    override func hitTest(_ point: NSPoint) -> NSView? { super.hitTest(point) == nil ? nil : self }
    override func layout() {
        super.layout()
        canvas.frame = bounds
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        metal?.surface.frame = bounds
        metal?.surface.contentsScale = backing
        CATransaction.commit()
        spinner.place(bounds.width - 27, bounds.height - 27, 16, 16)
        if previous != bounds.size {
            previous = bounds.size
            if fitting { fit() } else { adjust() }
        }
    }
    override func viewDidChangeBackingProperties() {
        super.viewDidChangeBackingProperties()
        metal?.surface.contentsScale = backing
        adjust()
    }
    func clear() {
        pending?.cancel()
        requested = nil
        background = nil
        detail = nil
        selection = nil
        page = .zero
        spinner.stopAnimation(nil)
        redraw()
    }
    func show(_ size: CGSize, preview: CGImage?) {
        clear()
        page = CGRect(origin: .zero, size: size)
        if let preview { background = cached(page, preview) }
        fit()
    }
    func fit() {
        guard !page.isEmpty, bounds.width > 64, bounds.height > 64 else { return }
        fitting = true
        let fit = min((bounds.width - 52) / page.width, (bounds.height - 52) / page.height)
        low = min(0.05, fit)
        high = max(64, fit * 4)
        focus = CGPoint(x: page.midX, y: page.midY)
        scale = fit
        adjust()
    }
    func zoom(_ factor: Double, at position: CGPoint? = nil) {
        guard !page.isEmpty else { return }
        let anchor = position ?? midpoint
        let p = local(anchor)
        scale = min(high, max(low, factor))
        focus = CGPoint(x: p.x - (anchor.x - bounds.midX) / scale,
                        y: p.y - (anchor.y - bounds.midY) / scale)
        fitting = false
        adjust()
    }
    func step(_ factor: Double) { zoom(scale * factor) }
    private func local(_ point: CGPoint) -> CGPoint {
        CGPoint(x: focus.x + (point.x - bounds.midX) / scale, y: focus.y + (point.y - bounds.midY) / scale)
    }
    private func viewRect(_ r: CGRect) -> CGRect {
        CGRect(x: bounds.midX + (r.minX - focus.x) * scale, y: bounds.midY + (r.minY - focus.y) * scale,
               width: r.width * scale, height: r.height * scale)
    }
    private func adjust() {
        guard !page.isEmpty else { return }
        focus.x = max(0, min(focus.x, page.width))
        focus.y = max(0, min(focus.y, page.height))
        onScale?(scale)
        redraw()
        schedule()
    }
    func refresh(preserve: Bool = false) {
        requested = nil
        if !preserve {
            // A previous tile may contain layers no longer visible.
            background = nil
            detail = nil
            redraw()
        }
        schedule()
    }
    private func schedule() {
        pending?.cancel()
        let work = DispatchWorkItem { [weak self] in self?.request() }
        pending = work
        DispatchQueue.main.asyncAfter(deadline: .now() + (requested == nil ? 0.005 : 0.115), execute: work)
    }
    private func request() {
        guard !page.isEmpty, !bounds.isEmpty else { return }
        let viewport = CGRect(origin: local(.zero), size: CGSize(width: bounds.width / scale, height: bounds.height / scale))
        let clipped = page.intersection(viewport.insetBy(dx: -56 / scale, dy: -56 / scale))
        guard !clipped.isEmpty else { return }
        let density = min(scale * backing, 6144 / max(clipped.width, clipped.height), sqrt(6_000_000 / clipped.width / clipped.height))
        guard density > 0, density.isFinite else { return }
        let tile = PreviewTile(x: clipped.minX, y: clipped.minY, scale: density,
                               width: max(1, Int((clipped.width * density).rounded())),
                               height: max(1, Int((clipped.height * density).rounded())))
        if let requested, requested.scale == density,
           requested.rect.insetBy(dx: -1 / density, dy: -1 / density).contains(page.intersection(viewport)) { return }
        requested = tile
        spinner.startAnimation(nil)
        onTile?(tile)
    }
    private func cached(_ rect: CGRect, _ image: CGImage) -> CachedTile {
        CachedTile(rect: rect, image: image, texture: useGPU ? metal?.upload(image) : nil)
    }
    func resolve(_ tile: PreviewTile, image: CGImage?) {
        guard requested == tile else { return }
        spinner.stopAnimation(nil)
        guard let image else { requested = nil; return }
        let c = cached(page.intersection(tile.rect), image)
        if tile.rect.insetBy(dx: -1 / tile.scale, dy: -1 / tile.scale).contains(page) {
            background = c
            detail = nil
        } else {
            detail = c
        }
        redraw()
    }
    private func updateMarker() {
        guard let selection, !page.isEmpty else { marker.isHidden = true; return }
        let rect = viewRect(selection).insetBy(dx: -2, dy: -2)
        marker.isHidden = !bounds.intersects(rect)
        if !marker.isHidden { marker.frame = rect }
    }
    private var visibleTiles: [CachedTile] { [background, detail].compactMap { $0 } }
    private func redraw() {
        let tiles = visibleTiles.compactMap { entry in entry.texture.map { (viewRect(entry.rect), $0) } }
        gpuActive = useGPU && window != nil && tiles.count == visibleTiles.count &&
            metal?.present(tiles, size: bounds.size, scale: backing) == true
        canvas.isHidden = !gpuActive
        updateMarker()
        needsDisplay = !gpuActive
    }
    override func draw(_ dirtyRect: NSRect) {
        Ink.desk.setFill()
        dirtyRect.fill()
        #if UI_SMOKE
        if gpuActive, let image = metal?.snapshot {
            NSImage(cgImage: image, size: bounds.size).draw(in: bounds, from: .zero, operation: .copy,
                                                           fraction: 1, respectFlipped: true, hints: nil)
            return
        }
        #endif
        guard !gpuActive, let ctx = NSGraphicsContext.current?.cgContext else { return }
        ctx.interpolationQuality = .high
        ctx.translateBy(x: 0, y: bounds.height)
        ctx.scaleBy(x: 1, y: -1)
        for tile in visibleTiles {
            var dest = viewRect(tile.rect)
            dest.origin.y = bounds.height - dest.maxY
            ctx.setFillColor(NSColor(white: 0.76, alpha: 1).cgColor)
            ctx.fill(dest)
            ctx.draw(tile.image, in: dest)
        }
    }
    override func resetCursorRects() { addCursorRect(bounds, cursor: .openHand) }
    override func mouseDown(with event: NSEvent) {
        window?.makeFirstResponder(self)
        down = convert(event.locationInWindow, from: nil)
        previousFocus = focus
        dragged = false
    }
    override func mouseDragged(with event: NSEvent) {
        guard let down else { return }
        let point = convert(event.locationInWindow, from: nil)
        guard dragged || hypot(point.x - down.x, point.y - down.y) > 3 else { return }
        dragged = true
        NSCursor.closedHand.set()
        fitting = false
        focus = CGPoint(x: previousFocus.x - (point.x - down.x) / scale, y: previousFocus.y - (point.y - down.y) / scale)
        adjust()
    }
    override func mouseUp(with event: NSEvent) {
        down = nil
        NSCursor.openHand.set()
        guard !dragged else { return }
        if event.clickCount > 1 { fit() }
        else { onPick?(local(convert(event.locationInWindow, from: nil))) }
    }
    override func magnify(with event: NSEvent) {
        zoom(scale * (1 + event.magnification), at: convert(event.locationInWindow, from: nil))
    }
    override func smartMagnify(with event: NSEvent) {
        if fitting { zoom(scale * 2, at: convert(event.locationInWindow, from: nil)) } else { fit() }
    }
    override func scrollWheel(with event: NSEvent) {
        if event.hasPreciseScrollingDeltas && !event.modifierFlags.contains(.command) {
            fitting = false
            focus.x -= event.scrollingDeltaX / scale
            focus.y -= event.scrollingDeltaY / scale
            adjust()
        } else {
            let speed = event.hasPreciseScrollingDeltas ? 0.012 : 0.09
            zoom(scale * exp(event.scrollingDeltaY * speed), at: convert(event.locationInWindow, from: nil))
        }
    }
    override func keyDown(with event: NSEvent) {
        switch event.keyCode {
        case 123: onStep?(-1)
        case 124: onStep?(1)
        case 53: onEscape?()
        default: super.keyDown(with: event)
        }
    }
}
