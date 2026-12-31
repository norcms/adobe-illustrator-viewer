import AppKit

extension Artboard {
    func containsArtwork(_ item: LayerItem) -> Bool {
        guard let b = item.bounds, b.count == 4 else { return false }
        return b[0] < x + w && b[2] > x && b[1] < y && b[3] > y - h
    }
    func highlight(_ item: LayerItem) -> CGRect? {
        guard containsArtwork(item), let b = item.bounds else { return nil }
        return CGRect(x: b[0] - x, y: y - b[3], width: b[2] - b[0], height: b[3] - b[1])
            .intersection(CGRect(x: 0, y: 0, width: w, height: h))
    }
}

extension LayerItem {
    var swatch: String? { color ?? fill ?? stroke }
    var displayName: String {
        guard let hint, kind == "group", !hint.isEmpty else { return name }
        return name + " · " + hint.prefix(60).replacingOccurrences(of: "\n", with: " ")
    }

    var category: String {
        if guide { return "參考線" }
        if unpainted { return "無填色及描邊路徑" }
        switch kind {
        case "layer": return "圖層"
        case "group": return "群組"
        case "text": return "文字"
        case "image": return linked ? "連結影像" : "內嵌影像"
        case "pdf": return "PDF 顯示群組"
        default: return "向量路徑"
        }
    }
    var symbolName: String {
        switch kind {
        case "layer", "pdf": return "square.3.layers.3d"
        case "group": return "folder"
        case "image": return "photo"
        case "text": return "textformat"
        default: return "square.fill"
        }
    }
}

private final class OutlineRef: NSObject {
    let id: Int
    init(_ id: Int) { self.id = id }
}

private final class LayerCell: NSTableCellView {
    static let reuseID = NSUserInterfaceItemIdentifier("layer")
    let eye = Tool("eye", tip: "切換顯示 · 按住 ⌥ 點按可獨立檢視")
    let icon = NSImageView()
    let lock = NSImageView()
    let label = Ink.label("", 12.5)
    let count = Ink.label("", 11, .regular, Ink.muted)
    override init(frame: CGRect) {
        super.init(frame: frame)
        identifier = Self.reuseID
        [icon, eye, label, count, lock].forEach { addSubview($0) }
        lock.image = Ink.symbol("lock.fill", size: 10)
        lock.contentTintColor = Ink.muted
        lock.toolTip = "原稿鎖定"
        count.alignment = .right
        textField = label
    }
    required init?(coder: NSCoder) { fatalError() }
    override func layout() {
        super.layout()
        let end = bounds.width - (eye.isHidden ? 4 : 32)
        let digits = count.stringValue.isEmpty ? 0 : min(count.intrinsicContentSize.width + 4, 54)
        icon.place(0, bounds.midY - 8, 16, 16)
        eye.place(bounds.width - 27, bounds.midY - 12, 26, 24)
        count.place(end - digits, bounds.midY - 8, digits, 16)
        lock.place(end - digits - 16, bounds.midY - 6, 12, 12)
        label.place(22, bounds.midY - 9, end - digits - 24 - (lock.isHidden ? 0 : 16), 18)
    }
}

final class LayerList: Panel, NSOutlineViewDelegate, NSOutlineViewDataSource, NSSearchFieldDelegate {
    var onSelection: ((Int?) -> Void)?
    var onVisibility: (() -> Void)?
    var onSwitchBoard: ((Int) -> Void)?
    private(set) var selected: Int?
    private(set) var solo: Int?
    private(set) var hiddenItems = Set<Int>()
    private(set) var counts = [Int]()
    private var original = Set<Int>()
    private var doc: NativeDocument?
    private var index = 0
    private let tabs = NSSegmentedControl(labels: ["圖層", "文字", "影像"], trackingMode: .selectOne, target: nil, action: nil)
    private let search = NSSearchField()
    private let local = NSButton(checkboxWithTitle: "目前畫板的物件", target: nil, action: nil)
    private let reset = Tool("arrow.counterclockwise", "還原", tip: "還原所有圖層的顯示狀態", size: 12)
    private let outline = NSOutlineView()
    private let column = NSTableColumn(identifier: .init("content"))
    private let scroller = NSScrollView()
    private let blank = NSTextField(wrappingLabelWithString: "")
    private let topLine = Panel(Ink.line)
    private let bottomLine = Panel(Ink.line)
    private let caption = Ink.label("", 11.5, .medium, Ink.muted)
    private let name = Ink.label("", 14, .semibold)
    private let detail = Ink.label("", 12, .regular, Ink.muted)
    private let isolate = Tool("viewfinder", "獨立檢視", style: .light, size: 12)
    private let copyItem = Tool("doc.on.doc", "複製", style: .light, size: 12)
    private var top = [Int]()
    private var branches = [Int: [Int]]()
    private var refs = [Int: OutlineRef]()
    private var flat = false
    private var restricting = true
    private var adjusting = false
    private var queryTask: DispatchWorkItem?

    override init(frame: NSRect) {
        super.init(frame: frame)
        tint(Ink.panel)
        [tabs, search, local, reset, scroller, blank, topLine, bottomLine, caption, name, detail, isolate, copyItem].forEach(addSubview)
        tabs.segmentDistribution = .fillEqually
        tabs.selectedSegment = 0
        tabs.target = self
        tabs.action = #selector(rebuild)
        tabs.font = .systemFont(ofSize: 12.5)
        search.delegate = self
        search.placeholderString = "搜尋整份圖稿"
        search.sendsSearchStringImmediately = true
        search.font = .systemFont(ofSize: 13)
        local.state = .on
        local.controlSize = .small
        local.font = .systemFont(ofSize: 12)
        local.target = self
        local.action = #selector(rebuild)
        reset.invoke = { [weak self] in self?.restore() }
        reset.contentTintColor = Ink.accent
        scroller.drawsBackground = false
        scroller.hasVerticalScroller = true
        scroller.autohidesScrollers = true
        scroller.borderType = .noBorder
        scroller.documentView = outline
        column.resizingMask = .autoresizingMask
        column.minWidth = 80
        outline.addTableColumn(column)
        outline.outlineTableColumn = column
        outline.headerView = nil
        outline.rowHeight = 28
        outline.indentationPerLevel = 12
        outline.style = .fullWidth
        outline.intercellSpacing = NSSize(width: 0, height: 1)
        outline.columnAutoresizingStyle = .uniformColumnAutoresizingStyle
        outline.backgroundColor = .clear
        outline.delegate = self
        outline.dataSource = self
        outline.target = self
        outline.doubleAction = #selector(expand)
        outline.allowsEmptySelection = true
        outline.setAccessibilityLabel("圖稿物件")
        blank.font = .systemFont(ofSize: 13)
        blank.textColor = Ink.muted
        blank.alignment = .center
        blank.maximumNumberOfLines = 5
        isolate.invoke = { [weak self] in
            guard let self, let id = self.selected else { return }
            self.toggle(id, isolate: true)
        }
        copyItem.invoke = { [weak self] in self?.copySelection() }
        name.isSelectable = true
        detail.isSelectable = true
    }
    required init?(coder: NSCoder) { fatalError() }

    override func layout() {
        super.layout()
        let w = bounds.width
        let bottom = bounds.height - (selected == nil ? 95 : 126)
        tabs.place(12, 13, w - 24, 28)
        search.place(14, 50, w - 28, 25)
        local.place(14, 83, w - 94, 22)
        reset.place(w - 73, 82, 60, 24)
        topLine.place(0, 114, w, 1)
        let formerHeight = scroller.frame.height
        scroller.place(8, 118, w - 16, bottom - 122)
        column.width = scroller.contentSize.width
        if scroller.frame.height < formerHeight, outline.selectedRow >= 0 {
            outline.scrollRowToVisible(outline.selectedRow)
        }
        blank.place(24, 148, w - 48, 100)
        bottomLine.place(0, bottom, w, 1)
        caption.place(16, bottom + 12, w - 32, 18)
        name.place(16, bottom + 33, w - 32, 22)
        detail.place(16, bottom + 58, w - 32, 20)
        isolate.place(15, bottom + 85, 111, 28)
        copyItem.place(134, bottom + 85, 96, 28)
    }

    func setDocument(_ document: NativeDocument?, board: Int) {
        adjusting = true
        queryTask?.cancel()
        outline.collapseItem(nil, collapseChildren: true)
        outline.deselectAll(nil)
        refs = [:]
        index = board
        doc = document
        selected = nil
        solo = nil
        search.stringValue = ""
        original = Set(document?.nodes.lazy.filter { !$0.visible }.map(\.id) ?? [])
        hiddenItems = original
        counts = ["layer", "text", "image"].map { kind in
            document?.nodes.reduce(0) { $0 + ($1.kind == kind ? 1 : 0) } ?? 0
        }
        for (i, label) in ["圖層", "文字", "影像"].enumerated() {
            let count = counts[i]
            let number = count > 999 ? String(format: "%.1fk", Double(count) / 1000) : String(count)
            tabs.setLabel("\(label) \(number)", forSegment: i)
        }
        tabs.selectedSegment = 0
        local.state = .on
        adjusting = false
        rebuild()
    }
    func changeBoard(_ board: Int, keep: Bool) {
        index = board
        if !keep { selected = nil }
        if let solo, let doc, !doc.boards[board].containsArtwork(doc.nodes[solo]) { self.solo = nil }
        rebuild()
    }
    func find() { window?.makeFirstResponder(search); search.selectText(nil) }
    func controlTextDidChange(_ obj: Notification) {
        queryTask?.cancel()
        let work = DispatchWorkItem { [weak self] in self?.rebuild() }
        queryTask = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.12, execute: work)
    }

    @objc private func rebuild() {
        adjusting = true
        defer { adjusting = false }
        top = []
        branches.removeAll(keepingCapacity: true)
        let query = search.stringValue.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        local.isEnabled = query.isEmpty
        local.title = query.isEmpty ? "目前畫板的物件" : "搜尋全部畫板"
        restricting = query.isEmpty && local.state == .on
        flat = !query.isEmpty || tabs.selectedSegment != 0
        if let doc {
            if flat {
                let target = ["", "text", "image"][max(0, tabs.selectedSegment)]
                top = doc.nodes.compactMap { n in
                    guard (target.isEmpty || n.kind == target) && allow(n) else { return nil }
                    guard query.isEmpty || n.name.lowercased().contains(query) || n.text?.lowercased().contains(query) == true else { return nil }
                    return n.id
                }
                if query.isEmpty {
                    top.sort { (doc.nodes[$0].bounds?.last ?? 0) > (doc.nodes[$1].bounds?.last ?? 0) }
                }
            } else { top = doc.roots.reversed().filter { allow(doc.nodes[$0]) } }
        }
        blank.isHidden = !top.isEmpty
        if query.isEmpty {
            blank.stringValue = ["未能取得圖層結構。", "沒有可讀取的文字。已轉為輪廓的字可在圖層中以路徑查看。", "這個範圍沒有影像物件。"][max(0, tabs.selectedSegment)]
        } else { blank.stringValue = "找不到相符項目。" }
        outline.reloadData()
        syncSelection()
        inspect()
    }
    private func allow(_ item: LayerItem) -> Bool {
        !restricting || item.kind == "layer" || item.bounds == nil || doc?.boards[index].containsArtwork(item) == true
    }
    private func children(_ item: Any?) -> [Int] {
        guard let id = (item as? OutlineRef)?.id, let doc else { return top }
        if flat || !doc.nodes.indices.contains(id) { return [] }
        if let result = branches[id] { return result }
        let result = doc.nodes[id].children.reversed().filter { allow(doc.nodes[$0]) }
        branches[id] = result
        return result
    }
    private func ref(_ id: Int) -> OutlineRef {
        if let value = refs[id] { return value }
        let entry = OutlineRef(id)
        refs[id] = entry
        return entry
    }
    func outlineView(_ outlineView: NSOutlineView, numberOfChildrenOfItem item: Any?) -> Int { children(item).count }
    func outlineView(_ outlineView: NSOutlineView, child index: Int, ofItem item: Any?) -> Any { ref(children(item)[index]) }
    func outlineView(_ outlineView: NSOutlineView, isItemExpandable item: Any) -> Bool { !children(item).isEmpty }
    func outlineView(_ outlineView: NSOutlineView, viewFor tableColumn: NSTableColumn?, item: Any) -> NSView? {
        guard let id = (item as? OutlineRef)?.id, let doc, doc.nodes.indices.contains(id) else { return nil }
        let node = doc.nodes[id]
        let row = outline.makeView(withIdentifier: LayerCell.reuseID, owner: nil) as? LayerCell ?? LayerCell(frame: .zero)
        let visible = shown(id)
        row.label.stringValue = node.displayName
        row.lock.isHidden = !node.locked
        row.label.textColor = visible ? Ink.bright : Ink.muted.withAlphaComponent(0.62)
        row.label.font = .systemFont(ofSize: 12.5, weight: node.kind == "layer" ? .medium : .regular)
        row.icon.image = Ink.symbol(node.symbolName, size: node.kind == "path" ? 11 : 13)
        let ink = Ink.swatch(node.swatch) ?? (node.kind == "layer" ? Ink.accent : Ink.muted)
        let dim = ink.redComponent * 0.22 + ink.greenComponent * 0.70 + ink.blueComponent * 0.08 < 0.33
        row.icon.contentTintColor = dim && node.kind == "layer" ? ink.blended(withFraction: 0.37, of: .white) : ink
        row.icon.alphaValue = visible ? 1 : 0.50
        row.eye.isHidden = node.kind == "pdf"
        row.eye.image = Ink.symbol(visible ? "eye" : "eye.slash", size: 13)
        row.eye.active = id == solo
        row.eye.invoke = { [weak self] in self?.toggle(id, isolate: NSEvent.modifierFlags.contains(.option)) }
        row.toolTip = node.category + " · " + node.name
        if !restricting && node.kind != "layer" && node.bounds != nil {
            let page = board(containing: node)
            row.count.stringValue = page.map { "#\($0 + 1)" } ?? "板外"
        } else {
            let count = children(item).count
            row.count.stringValue = count > 0 ? String(count) : ""
        }
        row.needsLayout = true
        return row
    }
    @objc private func expand() {
        let row = outline.clickedRow
        guard row >= 0, let item = outline.item(atRow: row) else { return }
        if outline.isItemExpanded(item) { outline.collapseItem(item) } else { outline.expandItem(item) }
    }
    private func board(containing item: LayerItem) -> Int? {
        guard let doc else { return nil }
        if doc.boards[index].containsArtwork(item) { return index }
        return doc.boards.firstIndex { $0.containsArtwork(item) }
    }
    func outlineViewSelectionDidChange(_ notification: Notification) {
        guard !adjusting, let doc else { return }
        let row = outline.selectedRow
        selected = row < 0 ? nil : (outline.item(atRow: row) as? OutlineRef)?.id
        if let id = selected {
            if let solo, !related(id, solo) { stopSolo() }
            if let dest = board(containing: doc.nodes[id]), dest != index { onSwitchBoard?(dest) }
        }
        inspect()
        onSelection?(selected)
    }
    private func syncSelection() {
        if let id = selected, let item = refs[id], outline.row(forItem: item) >= 0 {
            let index = outline.row(forItem: item)
            outline.selectRowIndexes(IndexSet(integer: index), byExtendingSelection: false)
            outline.scrollRowToVisible(index)
        } else { outline.deselectAll(nil) }
    }
    func reveal(_ id: Int?) {
        guard let doc else { return }
        if let id, !doc.nodes.indices.contains(id) { return }
        selected = id
        if let id {
            tabs.selectedSegment = 0
            search.stringValue = ""
            rebuild()
            adjusting = true
            for parent in ancestry(id).dropFirst().reversed() { outline.expandItem(ref(parent)) }
        }
        adjusting = true
        syncSelection()
        adjusting = false
        inspect()
        onSelection?(id)
    }
    private func ancestry(_ id: Int) -> [Int] {
        guard let doc else { return [] }
        var parents = [Int]()
        var current: Int? = id
        while let value = current, parents.count < 225 {
            parents.append(value)
            current = doc.nodes[value].parent
        }
        return parents
    }
    private func related(_ a: Int, _ b: Int) -> Bool { ancestry(a).contains(b) || ancestry(b).contains(a) }
    private func shown(_ id: Int) -> Bool {
        if let solo, !related(id, solo) { return false }
        return !ancestry(id).contains(where: hiddenItems.contains)
    }
    private func toggle(_ id: Int, isolate: Bool) {
        if isolate {
            if solo == id { stopSolo(); return }
            solo = id
            hiddenItems.subtract(ancestry(id))
            selected = id
            if let doc, let dest = board(containing: doc.nodes[id]), dest != index { onSwitchBoard?(dest) }
        } else {
            let wasVisible = shown(id)
            solo = nil
            if wasVisible { hiddenItems.insert(id) } else { hiddenItems.subtract(ancestry(id)) }
        }
        visibilityChanged()
    }
    func stopSolo() {
        guard solo != nil else { return }
        solo = nil
        visibilityChanged()
    }
    func restore() {
        hiddenItems = original
        solo = nil
        selected = nil
        visibilityChanged()
    }
    private func visibilityChanged() {
        adjusting = true
        outline.reloadData()
        syncSelection()
        adjusting = false
        inspect()
        onVisibility?()
        onSelection?(selected)
    }
    func copySelection() {
        guard let doc, let id = selected else { return }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(doc.nodes[id].text ?? doc.nodes[id].name, forType: .string)
    }
    private func inspect() {
        needsLayout = true
        reset.isEnabled = hiddenItems != original || solo != nil
        guard let doc else { return }
        isolate.isHidden = true
        copyItem.isHidden = true
        name.toolTip = nil
        detail.toolTip = nil
        guard let id = selected else {
            caption.stringValue = [doc.engine, doc.colorMode].filter { !$0.isEmpty }.joined(separator: "  ·  ")
            name.stringValue = "\(counts[0]) 個圖層    \(doc.boards.count) 個畫板"
            detail.stringValue = doc.nodes.isEmpty ? "此預覽沒有可獨立切換的物件。" : "點圖稿定位物件。⌥ 點眼睛可獨立檢視。"
            return
        }
        let node = doc.nodes[id]
        var text = node.category + (node.locked ? "  ·  鎖定" : "")
        if let b = node.bounds, b.count == 4 { text += String(format: "    %.1f × %.1f pt", b[2] - b[0], b[3] - b[1]) }
        caption.stringValue = text
        name.stringValue = node.name
        name.toolTip = node.name
        detail.stringValue = node.text ?? node.hint ?? (node.children.isEmpty ? (node.swatch ?? node.category) : "\(node.children.count) 個直屬物件")
        detail.toolTip = detail.stringValue
        isolate.isHidden = node.kind == "pdf" || node.bounds == nil
        isolate.title = id == solo ? "結束獨立檢視" : "獨立檢視"
        isolate.active = solo == id
        copyItem.title = node.text == nil ? "複製名稱" : "複製文字"
        copyItem.isHidden = false
    }
    #if UI_SMOKE
    func exercise() {
        guard let doc, let id = top.first(where: { shown($0) }) else { return }
        let initial = hiddenItems
        search.stringValue = doc.nodes[id].name
        rebuild()
        precondition(top.contains(id))
        search.stringValue = ""
        rebuild()
        toggle(id, isolate: false)
        precondition(!shown(id) && hiddenItems.contains(id))
        toggle(id, isolate: false)
        precondition(shown(id))
        toggle(id, isolate: true)
        precondition(solo == id)
        stopSolo()
        restore()
        precondition(solo == nil && hiddenItems == initial)
        if let child = doc.nodes[id].children.first(where: { allow(doc.nodes[$0]) }) {
            reveal(child)
            precondition(selected == child && outline.selectedRow >= 0)
        }
        NSLog("Layer smoke passed")
    }
    #endif
}
