import AppKit

// Controls share a quiet neutral background so the artwork retains its own colors.
enum Ink {
    static let panel = NSColor(srgbRed: 0.143, green: 0.145, blue: 0.165, alpha: 1)
    static let chrome = NSColor(srgbRed: 0.177, green: 0.178, blue: 0.202, alpha: 1)
    static let desk = NSColor(srgbRed: 0.096, green: 0.098, blue: 0.115, alpha: 1)
    static let line = NSColor(white: 1, alpha: 0.09)
    static let accent = NSColor(srgbRed: 0.72, green: 0.67, blue: 1, alpha: 1)
    static let violet = NSColor(srgbRed: 0.47, green: 0.37, blue: 0.93, alpha: 1)
    static let bright = NSColor(white: 0.97, alpha: 1)
    static let muted = NSColor(srgbRed: 0.71, green: 0.71, blue: 0.76, alpha: 1)

    static func swatch(_ code: String?) -> NSColor? {
        guard let code, code.hasPrefix("#"), code.count >= 7,
              let n = Int(code.dropFirst().prefix(6), radix: 16) else { return nil }
        return NSColor(srgbRed: CGFloat(n >> 16) / 255, green: CGFloat((n >> 8) & 255) / 255,
                       blue: CGFloat(n & 255) / 255, alpha: 1)
    }

    static func symbol(_ name: String, size: CGFloat = 14) -> NSImage? {
        NSImage(systemSymbolName: name, accessibilityDescription: nil)?
            .withSymbolConfiguration(.init(pointSize: size, weight: .medium))
    }

    static func label(_ title: String = "", _ size: CGFloat = 13, _ weight: NSFont.Weight = .regular,
                      _ color: NSColor = .labelColor) -> NSTextField {
        let field = NSTextField(labelWithString: title)
        field.font = .systemFont(ofSize: size, weight: weight)
        field.textColor = color
        field.lineBreakMode = .byTruncatingTail
        field.maximumNumberOfLines = 1
        return field
    }
}

extension NSView {
    func place(_ x: CGFloat, _ y: CGFloat, _ width: CGFloat, _ height: CGFloat) {
        let target = NSRect(x: x, y: y, width: max(width, 0), height: max(height, 0)).integral
        if frame != target { frame = target }
    }

    func tint(_ color: NSColor, radius: CGFloat = 0) {
        wantsLayer = true
        layer?.backgroundColor = color.cgColor
        layer?.cornerRadius = radius
        layer?.cornerCurve = .continuous
    }
}

class Panel: NSView {
    override var isFlipped: Bool { true }
    override init(frame: NSRect) { super.init(frame: frame) }
    required init?(coder: NSCoder) { fatalError() }
    convenience init(_ color: NSColor = .clear, radius: CGFloat = 0) {
        self.init(frame: .zero)
        tint(color, radius: radius)
    }
}

final class Tool: NSButton {
    enum Style { case plain, light, primary }
    var invoke: (() -> Void)?
    var active = false { didSet { update() } }
    private var style: Style = .plain
    private var hover = false
    private var area: NSTrackingArea?
    init(_ symbol: String, _ label: String = "", tip: String? = nil, style: Style = .plain,
         size: CGFloat = 13, action: (() -> Void)? = nil) {
        super.init(frame: .zero)
        self.style = style
        self.invoke = action
        title = label
        image = symbol.isEmpty ? nil : Ink.symbol(symbol, size: size)
        imagePosition = symbol.isEmpty ? .noImage : (label.isEmpty ? .imageOnly : .imageLeading)
        imageHugsTitle = true
        font = .systemFont(ofSize: size, weight: .medium)
        imageScaling = .scaleProportionallyDown
        lineBreakMode = .byTruncatingTail
        isBordered = false
        focusRingType = .default
        toolTip = tip
        setAccessibilityLabel(tip ?? label)
        target = self
        self.action = #selector(pressed)
        tint(.clear, radius: style == .primary ? 9 : 6)
        update()
    }
    required init?(coder: NSCoder) { fatalError() }
    @objc private func pressed() { invoke?() }
    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let area { removeTrackingArea(area) }
        let next = NSTrackingArea(rect: .zero, options: [.activeInActiveApp, .mouseEnteredAndExited, .inVisibleRect], owner: self, userInfo: nil)
        addTrackingArea(next)
        area = next
    }
    override func mouseEntered(with event: NSEvent) { hover = true; update() }
    override func mouseExited(with event: NSEvent) { hover = false; update() }
    override var isEnabled: Bool { didSet { update() } }
    private func update() {
        let over = hover && isEnabled
        let background: NSColor
        if style == .primary {
            background = over ? Ink.violet.highlight(withLevel: 0.13) ?? Ink.violet : Ink.violet
        } else if active {
            background = Ink.accent.withAlphaComponent(over ? 0.26 : 0.16)
        } else {
            background = NSColor(white: 1, alpha: over ? 0.13 : (style == .light ? 0.075 : 0))
        }
        layer?.backgroundColor = background.cgColor
        contentTintColor = active ? Ink.accent : Ink.bright
        alphaValue = isEnabled ? 1 : 0.47
    }
}

final class DropSurface: Panel {
    var onDrop: (([URL]) -> Void)?
    private let hint = Ink.label("放開以檢視圖稿", 23, .semibold, .white)
    private var dragActive = false {
        didSet {
            guard dragActive != oldValue else { return }
            if dragActive {
                addSubview(hint)
                needsLayout = true
            } else {
                hint.removeFromSuperview()
            }
        }
    }
    override init(frame: NSRect) {
        super.init(frame: frame)
        tint(Ink.desk)
        registerForDraggedTypes([.fileURL])
        hint.alignment = .center
        hint.tint(Ink.violet.withAlphaComponent(0.97), radius: 14)
    }
    required init?(coder: NSCoder) { fatalError() }
    override func layout() {
        super.layout()
        hint.place(bounds.midX - 150, bounds.midY - 25, 300, 52)
    }
    private func files(_ info: NSDraggingInfo) -> [URL] {
        info.draggingPasteboard.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL] ?? []
    }
    override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
        dragActive = !files(sender).isEmpty
        return dragActive ? .copy : []
    }
    override func draggingUpdated(_ sender: NSDraggingInfo) -> NSDragOperation { dragActive ? .copy : [] }
    override func draggingExited(_ sender: NSDraggingInfo?) { dragActive = false }
    override func prepareForDragOperation(_ sender: NSDraggingInfo) -> Bool { dragActive }
    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        dragActive = false
        let urls = files(sender)
        guard !urls.isEmpty else { return false }
        onDrop?(urls)
        return true
    }
    override func draggingEnded(_ sender: NSDraggingInfo) { dragActive = false }
}

final class WaitPanel: Panel {
    let cancel = Tool("xmark", "取消", style: .light)
    private let note = Ink.label("", 13, .medium)
    private let file = Ink.label("", 12, .regular, Ink.muted)
    private let card = Panel(Ink.chrome, radius: 15)
    private let spinner = NSProgressIndicator()
    override init(frame: NSRect) {
        super.init(frame: frame)
        tint(NSColor(white: 0, alpha: 0.46))
        addSubview(card)
        [spinner, note, file, cancel].forEach { card.addSubview($0) }
        spinner.style = .spinning
        spinner.controlSize = .regular
        card.layer?.borderWidth = 1
        card.layer?.borderColor = Ink.line.cgColor
        isHidden = true
    }
    required init?(coder: NSCoder) { fatalError() }
    func begin(_ name: String) {
        file.stringValue = name
        note.stringValue = "正在讀取圖稿…"
        spinner.startAnimation(nil)
        isHidden = false
    }
    func progress(_ text: String) { note.stringValue = text }
    func end() {
        isHidden = true
        spinner.stopAnimation(nil)
    }
    override func layout() {
        super.layout()
        card.place(bounds.midX - 210, bounds.midY - 42, 420, 84)
        spinner.place(22, 31, 22, 22)
        note.place(60, 21, 248, 21)
        file.place(60, 45, 248, 20)
        cancel.place(322, 25, 78, 34)
    }
    override func mouseDown(with event: NSEvent) {}
}
