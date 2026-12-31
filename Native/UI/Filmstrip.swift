import AppKit

private final class Timeline: Panel {
    static let stride: CGFloat = 92
    var selection = 0
    var images = [Int: NSImage]()
    var count = 0
    var pick: ((Int) -> Void)?
    func range(_ r: CGRect) -> Range<Int> {
        let a = max(0, Int(floor((r.minX - 8) / Self.stride)))
        let b = min(count, Int(ceil((r.maxX - 8) / Self.stride)))
        return a..<max(a, b)
    }
    func cell(_ i: Int) -> CGRect {
        CGRect(x: 8 + CGFloat(i) * Self.stride, y: 5, width: Self.stride, height: max(50, bounds.height - 10))
    }
    override func draw(_ dirtyRect: NSRect) {
        for i in range(dirtyRect) {
            let r = cell(i).insetBy(dx: 4, dy: 0)
            let active = i == selection
            let tile = NSBezierPath(roundedRect: r, xRadius: 8, yRadius: 8)
            (active ? Ink.accent.withAlphaComponent(0.14) : NSColor(white: 0, alpha: 0.10)).setFill()
            tile.fill()
            if active {
                Ink.accent.setStroke()
                tile.lineWidth = 1.5
                tile.stroke()
            }
            if let image = images[i] {
                let factor = min((r.width - 12) / image.size.width, (r.height - 30) / image.size.height)
                let w = image.size.width * factor
                let h = image.size.height * factor
                let target = CGRect(x: r.midX - w / 2, y: r.midY - 8 - h / 2, width: w, height: h)
                NSColor(white: 0.76, alpha: 1).setFill()
                target.fill()
                image.draw(in: target, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
            } else {
                Ink.line.setFill()
                NSBezierPath(roundedRect: CGRect(x: r.midX - 17, y: r.minY + 10, width: 34, height: r.height - 38), xRadius: 2, yRadius: 2).fill()
            }
            let title = NSAttributedString(string: String(format: "%02d", i + 1), attributes: [
                .font: NSFont.monospacedDigitSystemFont(ofSize: 11, weight: .medium),
                .foregroundColor: active ? Ink.accent : Ink.muted
            ])
            title.draw(at: CGPoint(x: r.midX - title.size().width / 2, y: r.maxY - 19))
        }
    }
    override func mouseDown(with event: NSEvent) {
        let point = convert(event.locationInWindow, from: nil)
        let i = Int(floor((point.x - 8) / Self.stride))
        if (0..<count).contains(i), cell(i).contains(point) { pick?(i) }
    }
    override func resetCursorRects() { addCursorRect(visibleRect, cursor: .pointingHand) }
}

final class Filmstrip: NSScrollView {
    private let timeline = Timeline(Ink.panel)
    private var fresh = Set<Int>()
    var requestVisible: (() -> Void)?
    var pick: ((Int) -> Void)? { didSet { timeline.pick = pick } }
    override init(frame: NSRect) {
        super.init(frame: frame)
        hasHorizontalScroller = true
        autohidesScrollers = true
        scrollerStyle = .overlay
        drawsBackground = false
        borderType = .noBorder
        documentView = timeline
        contentView.postsBoundsChangedNotifications = true
        NotificationCenter.default.addObserver(self, selector: #selector(scrolled),
                                                name: NSView.boundsDidChangeNotification, object: contentView)
        timeline.setAccessibilityLabel("畫板縮圖")
    }
    required init?(coder: NSCoder) { fatalError() }
    override func layout() {
        super.layout()
        let height = max(72, min(94, contentSize.height))
        if timeline.frame.height != height { timeline.setFrameSize(NSSize(width: timeline.frame.width, height: height)) }
    }
    @objc private func scrolled() { requestVisible?() }
    override func scrollWheel(with event: NSEvent) {
        if abs(event.scrollingDeltaY) > abs(event.scrollingDeltaX) {
            let x = contentView.bounds.minX - event.scrollingDeltaY * (event.hasPreciseScrollingDeltas ? 1 : 25)
            let r = CGRect(origin: CGPoint(x: x, y: 0), size: contentView.bounds.size)
            contentView.scroll(to: contentView.constrainBoundsRect(r).origin)
            reflectScrolledClipView(contentView)
        } else { super.scrollWheel(with: event) }
    }
    func configure(_ count: Int) {
        timeline.count = count
        timeline.place(0, 0, CGFloat(count) * Timeline.stride + 16, 94)
        timeline.images = [:]
        invalidateImages()
        timeline.needsDisplay = true
    }
    func invalidateImages() { fresh.removeAll(keepingCapacity: true) }
    func select(_ index: Int) {
        timeline.selection = index
        timeline.needsDisplay = true
        timeline.scrollToVisible(timeline.cell(index))
    }
    func next() -> Int? {
        let range = timeline.range(timeline.visibleRect)
        return range.first { !fresh.contains($0) }
    }
    func insert(_ image: CGImage?, at index: Int) {
        fresh.insert(index)
        if let image {
            timeline.images[index] = NSImage(cgImage: image, size: NSSize(width: image.width, height: image.height))
        } else {
            timeline.images[index] = NSImage(size: NSSize(width: 1, height: 1))
        }
        timeline.setNeedsDisplay(timeline.cell(index))
    }
    func preview(at index: Int) -> CGImage? {
        guard let image = timeline.images[index], image.size.width > 1 else { return nil }
        return image.cgImage(forProposedRect: nil, context: nil, hints: nil)
    }
}
