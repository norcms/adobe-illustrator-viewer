import AppKit

/// The illustration is generated from our bundled example, with no network assets.
private final class Seascape: Panel {
    let sample: NSImage? = Bundle.main.url(forResource: "scene", withExtension: "svg").flatMap { NSImage(contentsOf: $0) }
    override func draw(_ dirtyRect: NSRect) {
        guard let context = NSGraphicsContext.current?.cgContext else { return }
        context.saveGState()
        defer { context.restoreGState() }
        let scale = min(bounds.width / 460, bounds.height / 386)
        context.translateBy(x: bounds.midX, y: bounds.midY)
        context.scaleBy(x: scale, y: scale)
        let art = CGRect(x: -190, y: -138, width: 364, height: 291)
        for (index, angle) in [0.115, 0.032, -0.055].enumerated() {
            context.saveGState()
            context.rotate(by: angle)
            context.translateBy(x: CGFloat(2 - index) * 13, y: CGFloat(index - 2) * 5)
            let page = NSBezierPath(roundedRect: art, xRadius: 12, yRadius: 12)
            context.setShadow(offset: CGSize(width: 0, height: -8), blur: 18, color: NSColor.black.withAlphaComponent(0.28).cgColor)
            [Ink.violet, Ink.accent, Ink.chrome][index].setFill()
            page.fill()
            context.setShadow(offset: .zero, blur: 0, color: nil)
            if index == 2 {
                if let sample {
                    context.saveGState()
                    page.addClip()
                    sample.draw(in: art, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
                    context.restoreGState()
                } else {
                    NSApp.applicationIconImage.draw(in: art.insetBy(dx: 90, dy: 54), from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
                }
                let a = CGPoint(x: -108, y: 117), b = CGPoint(x: 8, y: 79), c = CGPoint(x: 113, y: 44)
                let tangent = NSBezierPath()
                tangent.move(to: a)
                tangent.line(to: c)
                tangent.lineWidth = 1.5
                NSColor.white.setStroke()
                tangent.stroke()
                for p in [a, b, c] {
                    let node = p == b ? NSBezierPath(rect: NSRect(x: p.x - 4, y: p.y - 4, width: 8, height: 8)) :
                        NSBezierPath(ovalIn: NSRect(x: p.x - 4, y: p.y - 4, width: 8, height: 8))
                    node.lineWidth = 1.5
                    Ink.violet.setFill()
                    node.fill()
                    node.stroke()
                }
                let cursor = NSBezierPath()
                cursor.move(to: CGPoint(x: 16, y: 85))
                for p in [(23, 121), (30, 110), (41, 124), (47, 120), (36, 106), (49, 103)] {
                    cursor.line(to: CGPoint(x: p.0, y: p.1))
                }
                cursor.close()
                cursor.lineWidth = 2
                cursor.lineJoinStyle = .round
                Ink.desk.setFill()
                cursor.fill()
                cursor.stroke()
            }
            context.restoreGState()
        }
    }
}

final class Welcome: Panel {
    let open = Tool("doc.badge.plus", "開啟檔案", tip: "開啟檔案  ⌘O", style: .primary, size: 14)
    let folder = Tool("folder", "開啟資料夾", tip: "開啟資料夾  ⇧⌘O", style: .light, size: 14)
    let sample = Tool("square.3.layers.3d", "試用範例", tip: "開啟內置的八層海景插畫", style: .light)
    private let artwork = Seascape(.clear)
    private let title = Ink.label("拖入 .ai 圖稿", 39, .bold)
    private let intro = Ink.label("逐頁查看畫板、展開圖層或搜尋文字。", 16, .regular, Ink.muted)
    private let hint = Ink.label("自動尋找圖稿旁的 Links 圖片及 Fonts 字體。", 12.5, .regular, Ink.muted)
    private let privacy = Ink.label("本機唯讀檢視，檔案不會上傳", 12, .regular, Ink.muted)
    private let shield = NSImageView()
    private let icon = NSImageView()
    private let wordmark = Ink.label("Illustrator File Viewer", 16, .semibold)

    override init(frame: NSRect) {
        super.init(frame: frame)
        tint(Ink.desk)
        [artwork, open, folder, sample, title, intro, hint, privacy, shield, icon, wordmark].forEach(addSubview)
        shield.image = Ink.symbol("lock.shield", size: 15)
        shield.contentTintColor = Ink.muted
        icon.image = NSApp.applicationIconImage
        let text = NSMutableAttributedString(string: title.stringValue, attributes: [.foregroundColor: Ink.bright, .font: title.font!])
        text.addAttribute(.foregroundColor, value: Ink.accent, range: (title.stringValue as NSString).range(of: ".ai"))
        title.attributedStringValue = text
        privacy.alignment = .center
    }
    required init?(coder: NSCoder) { fatalError() }
    override func layout() {
        super.layout()
        let spread = min(900, bounds.width - 54)
        let left = bounds.midX - spread / 2
        let sceneWidth = min(spread * 0.53, bounds.height * 0.80)
        let x = bounds.midX + spread * 0.065
        let middle = bounds.midY
        artwork.place(left + (spread * 0.53 - sceneWidth) / 2, middle - sceneWidth * 0.42, sceneWidth, sceneWidth * 0.84)
        icon.place(24, 19, 38, 38)
        wordmark.place(68, 28, 235, 24)
        title.place(x, middle - 108, 320, 58)
        intro.place(x, middle - 38, 328, 26)
        open.place(x, middle + 20, 135, 42)
        folder.place(x + 147, middle + 20, 148, 42)
        hint.place(x, middle + 80, 315, 22)
        sample.place(bounds.width - 144, 22, 116, 34)
        shield.place(bounds.midX - 102, bounds.height - 44, 17, 18)
        privacy.place(bounds.midX - 86, bounds.height - 43, 192, 20)
    }
    override func draw(_ dirtyRect: NSRect) {
        NSGradient(starting: NSColor(srgbRed: 0.20, green: 0.17, blue: 0.30, alpha: 1), ending: Ink.desk)?
            .draw(fromCenter: CGPoint(x: bounds.width * 0.32, y: bounds.midY), radius: 0,
                  toCenter: CGPoint(x: bounds.width * 0.32, y: bounds.midY), radius: bounds.height * 0.59, options: [])
    }
}
