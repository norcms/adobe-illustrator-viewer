import AppKit

private final class ResizeHandle: Panel {
    var move: ((CGFloat) -> Void)?
    override func resetCursorRects() { addCursorRect(bounds, cursor: .resizeLeftRight) }
    override func mouseDragged(with event: NSEvent) {
        move?(superview?.convert(event.locationInWindow, from: nil).x ?? 0)
    }
}

private struct ViewState {
    let hidden: Set<Int>
    let solo: Int?
    let pdf: Bool
    func draw(_ doc: NativeDocument, _ board: Int, _ tile: PreviewTile) throws -> CGImage {
        try doc.render(board: board, x: tile.x, y: tile.y, scale: tile.scale, width: tile.width, height: tile.height,
                       hidden: hidden, solo: solo, pdf: pdf)
    }
}

/// Only one render at a time. A gesture replaces any pending tile; thumbnails
/// occupy idle slots without delaying a queue of full-size viewport requests.
final class Studio: Panel {
    let open = Tool("doc.badge.plus", "開啟檔案", tip: "開啟檔案  ⌘O", style: .primary)
    let folder = Tool("folder", "開啟資料夾", tip: "開啟資料夾  ⇧⌘O", style: .light)
    let reload = Tool("arrow.clockwise", tip: "重新載入  ⌘R", size: 15)
    let close = Tool("xmark", tip: "關閉圖稿")
    let list = LayerList(frame: .zero)
    let paper = PaperView(frame: .zero)
    var onError: ((String) -> Void)?
    var onFrame: (() -> Void)?
    private(set) var doc: NativeDocument?
    private(set) var board = 0
    private var pdf = false
    private var state: ViewState { ViewState(hidden: list.hiddenItems, solo: list.solo, pdf: pdf) }
    private let chrome = Panel(Ink.chrome)
    private let tools = Panel(Ink.panel)
    private let footer = Panel(Ink.panel)
    private let strip = Filmstrip(frame: .zero)
    private let side = Tool("sidebar.left", tip: "顯示或隱藏側欄  ⌘\\", size: 16)
    private let icon = NSImageView()
    private let filename = Ink.label("", 14, .semibold)
    private let divider = ResizeHandle(.clear)
    private let line = Panel(Ink.line)
    private let previous = Tool("chevron.left", tip: "上個畫板  ⌘[")
    private let next = Tool("chevron.right", tip: "下個畫板  ⌘]")
    private let picker = NSPopUpButton(frame: .zero, pullsDown: false)
    private let zoomOut = Tool("minus", tip: "縮小  ⌘−")
    private let zoomIn = Tool("plus", tip: "放大  ⌘+")
    private let amount = Tool("", "100%", tip: "實際大小  ⌘1")
    private let fit = Tool("arrow.up.left.and.arrow.down.right", tip: "符合視窗  ⌘0", size: 14)
    private let film = Tool("rectangle.split.3x1", tip: "顯示或隱藏畫板縮圖", size: 15)
    private let solo = Tool("xmark.circle.fill", "結束獨立檢視", tip: "結束獨立檢視  Esc", style: .primary)
    private let status = Ink.label("", 12, .regular, Ink.muted)
    private let mode = Tool("doc.text.magnifyingglass", "預覽模式", tip: "檢視預覽模式", size: 12)
    private let info = Tool("info.circle", tip: "檔案資料  ⌘I", size: 15)
    private var preferredWidth = CGFloat(UserDefaults.standard.double(forKey: "layerWidth"))
    private var collapsed = false
    private var showFilm = !UserDefaults.standard.bool(forKey: "hideFilm")
    private var revision = 0
    private var selectionToken = 0
    private var pending: PreviewTile?
    private var busy = false
    private var paused = false
    private var linkStatus: String?
    private var lastPreview: TimeInterval = 0
    private var queueThumbnails: DispatchWorkItem?
    private let renderer = DispatchQueue(label: "ifv.viewport", qos: .userInitiated)
    private var sideWidth: CGFloat {
        collapsed ? 0 : min(max(preferredWidth > 0 ? preferredWidth : 300, 266), min(bounds.width - 480, 560))
    }
    private var filmHeight: CGFloat { showFilm && (doc?.boards.count ?? 0) > 1 ? 96 : 0 }
    private var switchable: Bool { doc?.hasPDF == true && doc?.nodes.isEmpty == false }

    override init(frame: NSRect) {
        super.init(frame: frame)
        tint(Ink.desk)
        [chrome, list, tools, paper, strip, footer, line, divider, solo].forEach(addSubview)
        [side, icon, filename, close, reload, folder, open].forEach(chrome.addSubview)
        [previous, next, picker, zoomOut, amount, zoomIn, fit, film].forEach(tools.addSubview)
        [status, mode, info].forEach(footer.addSubview)
        icon.image = NSApp.applicationIconImage
        side.invoke = { [weak self] in self?.toggleSidebar() }
        previous.invoke = { [weak self] in self?.step(-1) }
        next.invoke = { [weak self] in self?.step(1) }
        picker.target = self
        picker.action = #selector(jump)
        picker.lineBreakMode = .byTruncatingTail
        picker.setAccessibilityLabel("選擇畫板")
        zoomOut.invoke = { [weak self] in self?.paper.step(0.8) }
        zoomIn.invoke = { [weak self] in self?.paper.step(1.25) }
        fit.invoke = { [weak self] in self?.paper.fit() }
        amount.invoke = { [weak self] in self?.paper.zoom(1) }
        amount.font = .monospacedDigitSystemFont(ofSize: 12, weight: .medium)
        film.invoke = { [weak self] in self?.toggleFilm() }
        mode.invoke = { [weak self] in self?.togglePDF() }
        info.invoke = { [weak self] in self?.details() }
        solo.invoke = { [weak self] in self?.list.stopSolo() }
        solo.isHidden = true
        divider.move = { [weak self] x in
            guard let self else { return }
            self.preferredWidth = max(266, min(self.bounds.width - 480, x))
            UserDefaults.standard.set(Double(self.preferredWidth), forKey: "layerWidth")
            self.needsLayout = true
        }
        list.onVisibility = { [weak self] in self?.redraw() }
        list.onSelection = { [weak self] id in self?.highlight(id) }
        list.onSwitchBoard = { [weak self] i in self?.choose(i, keep: true) }
        paper.onTile = { [weak self] tile in self?.enqueue(tile) }
        paper.onScale = { [weak self] scale in
            self?.amount.title = String(format: scale < 0.1 ? "%.1f%%" : "%.0f%%", scale * 100)
        }
        paper.onPick = { [weak self] p in self?.pick(p) }
        paper.onStep = { [weak self] delta in self?.step(delta) }
        paper.onEscape = { [weak self] in self?.escape() }
        strip.pick = { [weak self] i in self?.choose(i) }
        strip.requestVisible = { [weak self] in self?.scheduleThumbnails() }
        paper.useGPU = !UserDefaults.standard.bool(forKey: "disableMetal")
    }
    required init?(coder: NSCoder) { fatalError() }

    override func layout() {
        super.layout()
        let w = bounds.width, h = bounds.height
        let x = max(0, sideWidth), available = w - x
        chrome.place(0, 0, w, 52)
        side.place(14, 10, 34, 32)
        icon.place(60, 10, 32, 32)
        let end = min(w - 352, 106 + filename.intrinsicContentSize.width)
        filename.place(100, 16, end - 100, 22)
        close.place(end + 3, 12, 28, 28)
        reload.place(w - 306, 10, 34, 32)
        folder.place(w - 262, 9, 124, 34)
        open.place(w - 128, 9, 113, 34)
        side.active = !collapsed
        [list, line, divider].forEach { $0.isHidden = collapsed }
        if !collapsed {
            list.place(0, 52, x, h - 52)
            line.place(x - 1, 52, 1, h - 52)
            divider.place(x - 3, 52, 6, h - 52)
        }
        tools.place(x, 52, available, 46)
        previous.place(10, 9, 28, 28)
        next.place(40, 9, 28, 28)
        picker.place(76, 9, min(available - 304, 310), 28)
        zoomOut.place(available - 217, 8, 30, 30)
        amount.place(available - 185, 8, 62, 30)
        zoomIn.place(available - 121, 8, 30, 30)
        fit.place(available - 80, 8, 30, 30)
        film.place(available - 41, 8, 30, 30)
        film.isEnabled = (doc?.boards.count ?? 0) > 1
        film.active = filmHeight > 0
        paper.place(x, 98, available, h - 132 - filmHeight)
        strip.isHidden = filmHeight == 0
        strip.place(x, h - 34 - filmHeight, available, filmHeight)
        footer.place(x, h - 34, available, 34)
        status.place(15, 8, available - 236, 18)
        mode.place(available - 206, 3, 159, 28)
        info.place(available - 39, 3, 28, 28)
        solo.place(x + 14, 111, 165, 34)
    }

    func setDocument(_ document: NativeDocument?) {
        revision += 1
        selectionToken += 1
        pending = nil
        pdf = false
        linkStatus = nil
        doc = document
        board = document?.boards.firstIndex(where: \.selected) ?? 0
        picker.removeAllItems()
        list.setDocument(document, board: board)
        strip.configure(document?.boards.count ?? 0)
        paper.clear()
        guard let doc else { return }
        filename.stringValue = doc.url.lastPathComponent
        filename.toolTip = doc.url.path
        for (i, item) in doc.boards.enumerated() {
            picker.addItem(withTitle: String(format: "%02d    ", i + 1) + item.name)
        }
        needsLayout = true
        layoutSubtreeIfNeeded()
        choose(board)
    }
    func pause(_ value: Bool) {
        paused = value
        if !paused { service() }
    }
    private func choose(_ i: Int, keep: Bool = false) {
        guard let doc, doc.boards.indices.contains(i) else { return }
        revision += 1
        selectionToken += 1
        pending = nil
        board = i
        let b = doc.boards[i]
        let oldSolo = list.solo
        list.changeBoard(i, keep: keep)
        if oldSolo != list.solo { strip.configure(doc.boards.count) }
        picker.selectItem(at: i)
        previous.isEnabled = i > 0
        next.isEnabled = i + 1 < doc.boards.count
        strip.select(i)
        paper.show(CGSize(width: b.w, height: b.h), preview: strip.preview(at: i))
        if !keep { window?.makeFirstResponder(paper) }
        highlight(list.selected)
        updateStatus()
    }
    @objc private func jump() { choose(picker.indexOfSelectedItem) }
    func step(_ delta: Int) { choose(board + delta) }
    private func updateStatus() {
        guard let doc else { return }
        let b = doc.boards[board]
        let count = String(format: "畫板 %02d / %02d", board + 1, doc.boards.count)
        status.stringValue = linkStatus ?? (count + String(format: "     %.0f × %.0f pt", b.w, b.h))
        status.textColor = linkStatus == nil ? Ink.muted : Ink.accent
        mode.title = pdf ? "PDF 預覽" : doc.engine
        mode.image = Ink.symbol(switchable ? "arrow.left.arrow.right" : "doc.text.magnifyingglass", size: 13)
        mode.toolTip = switchable ? "切換原生圖層與 PDF 預覽" : "檔案資料"
        solo.isHidden = list.solo == nil || pdf
        info.active = !doc.warnings.isEmpty || (linkStatus == nil && doc.linkedCount < doc.linkCount)
    }
    func loadingLinks(_ completed: Int, _ total: Int) {
        linkStatus = "配對連結圖片　\(completed) / \(total)"
        updateStatus()
        let now = ProcessInfo.processInfo.systemUptime
        if completed == 0 { lastPreview = now }
        if now - lastPreview >= 2.5 && completed < total && !busy && pending == nil && !pdf {
            lastPreview = now
            paper.refresh(preserve: true)
        }
    }
    func linksReady() {
        linkStatus = nil
        updateStatus()
        if !pdf {
            revision += 1
            pending = nil
            strip.invalidateImages()
            paper.refresh(preserve: true)
        }
    }
    private func togglePDF() {
        guard switchable else { details(); return }
        redraw(pdf: !pdf)
    }
    private func redraw(pdf usePDF: Bool = false) {
        guard let doc else { return }
        revision += 1
        selectionToken += 1
        pending = nil
        pdf = usePDF
        strip.configure(doc.boards.count)
        paper.refresh()
        highlight(list.selected)
        updateStatus()
    }
    private func highlight(_ id: Int?) {
        guard let doc, let id, !pdf else { paper.selection = nil; return }
        paper.selection = doc.boards[board].highlight(doc.nodes[id])
    }
    private func pick(_ point: CGPoint) {
        guard let doc, !pdf else { return }
        selectionToken += 1
        let token = selectionToken
        let view = state, n = board
        let b = doc.boards[n]
        guard point.x >= 0, point.y >= 0, point.x < b.w, point.y < b.h else { list.reveal(nil); return }
        renderer.async { [weak self] in
            let id = doc.hitTest(board: n, x: point.x, y: point.y, hidden: view.hidden, solo: view.solo)
            DispatchQueue.main.async { [weak self] in
                guard let self, token == self.selectionToken else { return }
                if id != nil && self.collapsed { self.toggleSidebar() }
                self.list.reveal(id)
            }
        }
    }
    func toggleSidebar() { collapsed.toggle(); needsLayout = true }
    func toggleFilm() {
        showFilm.toggle()
        UserDefaults.standard.set(!showFilm, forKey: "hideFilm")
        needsLayout = true
        layoutSubtreeIfNeeded()
        strip.select(board)
        scheduleThumbnails()
    }
    func toggleMetal() {
        paper.useGPU.toggle()
        UserDefaults.standard.set(!paper.useGPU, forKey: "disableMetal")
    }
    func find() {
        if collapsed { toggleSidebar(); layoutSubtreeIfNeeded() }
        list.find()
    }
    func escape() {
        if list.solo != nil { list.stopSolo() }
        else { list.reveal(nil); window?.makeFirstResponder(paper) }
    }
    private func enqueue(_ tile: PreviewTile) {
        pending = tile
        service()
    }
    private func scheduleThumbnails() {
        queueThumbnails?.cancel()
        let work = DispatchWorkItem { [weak self] in self?.service() }
        queueThumbnails = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.08, execute: work)
    }
    private func service() {
        guard !busy, !paused, let doc else { return }
        let view = state, token = revision
        let full = pending != nil
        let n: Int, tile: PreviewTile
        if let request = pending {
            pending = nil
            tile = request
            n = board
        } else {
            guard filmHeight > 0, let i = strip.next() else { return }
            n = i
            let b = doc.boards[i]
            let scale = min(160 / b.w, 114 / b.h)
            tile = PreviewTile(x: 0, y: 0, scale: scale, width: max(1, Int((scale * b.w).rounded())),
                               height: max(1, Int((scale * b.h).rounded())))
        }
        busy = true
        renderer.async { [weak self] in
            let result = autoreleasepool { Result { try view.draw(doc, n, tile) } }
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                self.busy = false
                if token == self.revision {
                    if full {
                        self.paper.resolve(tile, image: try? result.get())
                        if case .failure(let error) = result { self.onError?(error.localizedDescription) }
                        else { self.onFrame?() }
                    } else {
                        self.strip.insert(try? result.get(), at: n)
                    }
                }
                if self.pending != nil || !full { self.service() }
                else { self.scheduleThumbnails() }
            }
        }
    }
    func details() {
        guard let doc, let window else { return }
        var lines: [String] = []
        if let size = try? doc.url.resourceValues(forKeys: [.fileSizeKey]).fileSize {
            lines.append("檔案大小　" + ByteCountFormatter.string(fromByteCount: Int64(size), countStyle: .file))
        }
        lines.append("預覽　\(mode.title)  ·  \(paper.rendererName)")
        if !doc.colorMode.isEmpty { lines.append("色彩模式　" + doc.colorMode) }
        lines.append("畫板　\(doc.boards.count)　圖層　\(list.counts[0])")
        lines.append("文字　\(list.counts[1])　影像　\(list.counts[2])")
        lines.append("已配對連結　\(doc.linkedCount) / \(doc.linkCount)")
        if !doc.fonts.isEmpty { lines.append("字體　" + doc.fonts.joined(separator: "、")) }
        lines.append(contentsOf: doc.warnings)
        lines.append("\n預覽或會出現字體、色彩及透明度差異，請勿用作印刷校樣。")
        let dialog = NSAlert()
        dialog.messageText = doc.url.lastPathComponent
        let scroll = NSScrollView(frame: NSRect(x: 0, y: 0, width: 375, height: 212))
        let text = NSTextView(frame: scroll.bounds)
        text.isEditable = false
        text.drawsBackground = false
        text.font = .systemFont(ofSize: 13)
        text.textColor = .labelColor
        text.string = lines.joined(separator: "\n")
        text.isVerticallyResizable = true
        text.textContainer?.widthTracksTextView = true
        scroll.drawsBackground = false
        scroll.hasVerticalScroller = true
        scroll.documentView = text
        dialog.accessoryView = scroll
        dialog.addButton(withTitle: "完成")
        dialog.beginSheetModal(for: window)
    }
}
