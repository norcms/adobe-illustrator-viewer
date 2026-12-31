import AppKit
import UniformTypeIdentifiers

private final class LinkRequest {
    private let lock = NSLock()
    private var active = true
    func cancel() { lock.withLock { active = false } }
    func keepGoing() -> Bool { lock.withLock { active } }
}

@main
final class ViewerApp: NSObject, NSApplicationDelegate, NSMenuItemValidation {
    static func main() {
        let app = NSApplication.shared
        let delegate = ViewerApp()
        app.delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
    }
    private let title = "Illustrator File Viewer"
    private var window: NSWindow!
    private var surface: DropSurface!
    private var home: Welcome!
    private var studio: Studio!
    private var wait: WaitPanel!
    private let recent = NSMenu(title: "最近開啟")
    private var early = [URL]()
    private var generation = 0
    private let loader = DispatchQueue(label: "ifv.read", qos: .userInitiated)
    private let linker = DispatchQueue(label: "ifv.links", qos: .utility)
    private var linkRequest: LinkRequest?
    private var loading: DispatchWorkItem?
    private let extensions = ["ai", "ait", "pdf", "eps"]
    #if UI_SMOKE
    private var captured = false
    private var started: TimeInterval = 0
    #endif

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.regular)
        NSApp.appearance = NSAppearance(named: .darkAqua)
        let screen = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1280, height: 800)
        let area = NSRect(x: 0, y: 0, width: min(1440, screen.width * 0.93), height: min(960, screen.height * 0.9))
        window = NSWindow(contentRect: area, styleMask: [.titled, .closable, .resizable, .miniaturizable], backing: .buffered, defer: false)
        window.contentMinSize = NSSize(width: 790, height: 510)
        window.title = title
        window.backgroundColor = Ink.panel
        window.isReleasedWhenClosed = false
        window.center()
        surface = DropSurface(frame: area)
        window.contentView = surface
        home = Welcome(frame: area)
        studio = Studio(frame: area)
        wait = WaitPanel(frame: area)
        studio.isHidden = true
        for page in [home!, studio!, wait!] as [NSView] {
            page.autoresizingMask = [.width, .height]
            surface.addSubview(page)
        }
        setup()
        menus()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        if early.isEmpty, let path = CommandLine.arguments.dropFirst().first, !path.hasPrefix("-") {
            early = [URL(fileURLWithPath: path)]
        }
        #if UI_SMOKE
        if ProcessInfo.processInfo.environment["IFV_UI_SMALL"] == "1" {
            window.setContentSize(NSSize(width: 790, height: 510))
        }
        if ProcessInfo.processInfo.environment["IFV_UI_CPU"] == "1" { studio.paper.useGPU = false }
        #endif
        if !early.isEmpty { openSelection(early); early = [] }
        #if UI_SMOKE
        if wait.isHidden { capture() }
        DispatchQueue.main.asyncAfter(deadline: .now() + 180) { NSLog("UI capture timed out"); exit(2) }
        #endif
    }
    private func setup() {
        surface.onDrop = { [weak self] urls in self?.openSelection(urls) }
        for button in [home.open, studio.open] { button.invoke = { [weak self] in self?.choose(folder: false) } }
        for button in [home.folder, studio.folder] { button.invoke = { [weak self] in self?.choose(folder: true) } }
        home.sample.invoke = { [weak self] in self?.sample() }
        studio.close.invoke = { [weak self] in self?.closeDocument() }
        studio.reload.invoke = { [weak self] in self?.reload() }
        studio.onError = { [weak self] message in self?.error(message) }
        wait.cancel.invoke = { [weak self] in self?.cancel() }
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    func application(_ sender: NSApplication, openFiles filenames: [String]) {
        let urls = filenames.map { URL(fileURLWithPath: $0) }
        if window == nil { early = urls } else { openSelection(urls) }
        sender.reply(toOpenOrPrint: .success)
    }

    private func menus() {
        let bar = NSMenu()
        func menu(_ name: String) -> NSMenu {
            let root = NSMenuItem()
            let m = NSMenu(title: name)
            bar.addItem(root)
            root.submenu = m
            return m
        }
        func item(_ m: NSMenu, _ name: String, _ command: String, _ key: String = "") {
            let entry = m.addItem(withTitle: name, action: #selector(performCommand(_:)), keyEquivalent: key)
            entry.target = self
            entry.representedObject = command
        }
        let app = menu(title)
        app.addItem(withTitle: "關於 " + title, action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        app.addItem(.separator())
        app.addItem(withTitle: "隱藏 " + title, action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        app.addItem(withTitle: "結束 " + title, action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let file = menu("檔案")
        item(file, "開啟檔案…", "open", "o")
        item(file, "開啟資料夾…", "folder", "O")
        let history = NSMenuItem(title: recent.title, action: nil, keyEquivalent: "")
        history.submenu = recent
        file.addItem(history)
        updateRecents()
        item(file, "試用海景範例", "sample")
        file.addItem(.separator())
        item(file, "在 Finder 顯示", "reveal")
        item(file, "檔案資料", "info", "i")
        item(file, "重新載入", "reload", "r")
        item(file, "關閉", "close", "w")
        let edit = menu("編輯")
        for (name, key, action) in [("還原", "z", "undo:"), ("剪下", "x", "cut:"), ("複製", "c", "copy:"), ("貼上", "v", "paste:"), ("全選", "a", "selectAll:")] {
            edit.addItem(withTitle: name, action: NSSelectorFromString(action), keyEquivalent: key)
        }
        item(edit, "搜尋圖層及物件", "find", "f")
        let view = menu("顯示")
        for (name, cmd, key) in [("符合視窗", "fit", "0"), ("實際大小", "actual", "1"), ("放大", "in", "="),
                                 ("縮小", "out", "-"), ("上個畫板", "prev", "["), ("下個畫板", "next", "]"),
                                 ("顯示或隱藏側欄", "side", "\\"), ("顯示或隱藏畫板縮圖", "film", "t"),
                                 ("還原圖層顯示", "reset", ""), ("結束獨立檢視", "escape", "")] {
            item(view, name, cmd, key)
        }
        view.addItem(.separator())
        item(view, "使用 Metal 加速顯示", "gpu")
        let windowMenu = menu("視窗")
        windowMenu.addItem(withTitle: "縮小", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windowMenu.addItem(withTitle: "縮放", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        NSApp.windowsMenu = windowMenu
        NSApp.mainMenu = bar
    }
    func validateMenuItem(_ menuItem: NSMenuItem) -> Bool {
        guard let command = menuItem.representedObject as? String, let studio else { return true }
        switch command {
        case "open", "folder", "close", "sample": return true
        case "gpu":
            menuItem.state = studio.paper.useGPU ? .on : .off
            return true
        case "escape": return studio.list.solo != nil
        case "prev": return studio.board > 0
        case "next": return studio.board + 1 < (studio.doc?.boards.count ?? 0)
        default: return studio.doc != nil && wait.isHidden
        }
    }
    @objc private func performCommand(_ item: NSMenuItem) {
        guard let command = item.representedObject as? String else { return }
        switch command {
        case "open": choose(folder: false)
        case "folder": choose(folder: true)
        case "sample": sample()
        case "close":
            if !wait.isHidden { cancel() }
            else if studio.doc == nil { window.performClose(nil) }
            else { closeDocument() }
        case "reload": reload()
        case "reveal":
            if let doc = studio.doc { NSWorkspace.shared.activateFileViewerSelecting([doc.url]) }
        case "info": studio.details()
        case "fit": studio.paper.fit()
        case "actual": studio.paper.zoom(1)
        case "in": studio.paper.step(1.25)
        case "out": studio.paper.step(0.8)
        case "prev": studio.step(-1)
        case "next": studio.step(1)
        case "side": studio.toggleSidebar()
        case "film": studio.toggleFilm()
        case "find": studio.find()
        case "reset": studio.list.restore()
        case "escape": studio.escape()
        case "gpu": studio.toggleMetal()
        default: break
        }
    }
    @objc func copy(_ sender: Any?) { studio?.list.copySelection() }
    @objc func cancelOperation(_ sender: Any?) {
        if !wait.isHidden { cancel() } else { studio.escape() }
    }
    private func updateRecents() {
        recent.removeAllItems()
        for url in NSDocumentController.shared.recentDocumentURLs.prefix(12) where url.isFileURL {
            let entry = recent.addItem(withTitle: url.lastPathComponent, action: #selector(reopen(_:)), keyEquivalent: "")
            entry.representedObject = url
            entry.target = self
            entry.toolTip = url.path
        }
        if recent.numberOfItems == 0 { recent.addItem(withTitle: "未有記錄", action: nil, keyEquivalent: "") }
        recent.addItem(.separator())
        recent.addItem(withTitle: "清除記錄", action: #selector(clearRecent), keyEquivalent: "").target = self
    }
    @objc private func reopen(_ item: NSMenuItem) {
        if let url = item.representedObject as? URL { open(url) }
    }
    @objc private func clearRecent() {
        NSDocumentController.shared.clearRecentDocuments(nil)
        updateRecents()
    }

    private func sample() {
        guard let url = Bundle.main.url(forResource: "Seaside", withExtension: "ai") else { error("未能讀取內置範例。"); return }
        open(url)
    }
    private func choose(folder: Bool) {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = folder
        panel.canChooseFiles = !folder
        panel.allowsMultipleSelection = !folder
        if !folder {
            panel.allowedContentTypes = extensions.compactMap { UTType(filenameExtension: $0) }
            panel.allowsOtherFileTypes = true
        }
        panel.beginSheetModal(for: window) { [weak self] response in
            if response == .OK { self?.openSelection(panel.urls) }
        }
    }
    private func openSelection(_ urls: [URL]) {
        let files = urls.filter(\.isFileURL)
        if files.count == 1, let url = files.first, (try? url.resourceValues(forKeys: [.isDirectoryKey]))?.isDirectory != true {
            open(url)
            return
        }
        var choices = [URL]()
        for url in files {
            if (try? url.resourceValues(forKeys: [.isDirectoryKey]))?.isDirectory == true {
                let entries = (try? FileManager.default.contentsOfDirectory(at: url, includingPropertiesForKeys: [.isRegularFileKey, .isSymbolicLinkKey], options: [.skipsHiddenFiles])) ?? []
                choices += entries.filter { file in
                    guard extensions.contains(file.pathExtension.lowercased()),
                          let p = try? file.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey]) else { return false }
                    return p.isRegularFile == true && p.isSymbolicLink != true
                }
            } else if extensions.contains(url.pathExtension.lowercased()) { choices.append(url) }
        }
        choices.sort { $0.lastPathComponent.localizedStandardCompare($1.lastPathComponent) == .orderedAscending }
        guard !choices.isEmpty else { error("這個資料夾內找不到可檢視的圖稿。"); return }
        if choices.count == 1 { open(choices[0]); return }
        let dialog = NSAlert()
        dialog.messageText = "選擇圖稿"
        let popup = NSPopUpButton(frame: NSRect(x: 0, y: 0, width: 380, height: 30))
        for (i, url) in choices.enumerated() {
            popup.addItem(withTitle: "\(i + 1)   " + url.lastPathComponent)
            popup.lastItem?.toolTip = url.path
        }
        if let preferred = choices.firstIndex(where: { ["ai", "ait"].contains($0.pathExtension.lowercased()) }) {
            popup.selectItem(at: preferred)
        }
        dialog.accessoryView = popup
        dialog.addButton(withTitle: "開啟")
        dialog.addButton(withTitle: "取消")
        dialog.beginSheetModal(for: window) { [weak self] response in
            if response == .alertFirstButtonReturn, choices.indices.contains(popup.indexOfSelectedItem) {
                self?.open(choices[popup.indexOfSelectedItem])
            }
        }
    }
    private func reload() { if let url = studio.doc?.url { open(url) } }
    private func closeDocument() {
        cancel()
        linkRequest?.cancel()
        studio.onFrame = nil
        studio.setDocument(nil)
        studio.isHidden = true
        home.isHidden = false
        window.representedURL = nil
        window.title = title
        window.makeFirstResponder(home.open)
    }
    private func cancel() {
        generation += 1
        loading?.cancel()
        loading = nil
        wait.end()
        studio.pause(false)
    }
    private func open(_ url: URL) {
        generation += 1
        let token = generation
        loading?.cancel()
        studio.pause(true)
        wait.begin(url.lastPathComponent)
        window.makeFirstResponder(wait.cancel)
        #if UI_SMOKE
        started = ProcessInfo.processInfo.systemUptime
        let deferLinks = ProcessInfo.processInfo.environment["IFV_UI_PROGRESS"] == "1"
        #else
        let deferLinks = true
        #endif
        let task = DispatchWorkItem { [weak self] in
            let result = autoreleasepool {
                Result {
                    try NativeDocument(url: url, deferLinks: deferLinks) { [weak self] message in
                        DispatchQueue.main.async { [weak self] in
                            guard self?.generation == token else { return }
                            self?.wait.progress(message)
                        }
                    }
                }
            }
            DispatchQueue.main.async { [weak self] in
                guard let self, self.generation == token else { return }
                self.loading = nil
                self.wait.end()
                defer { self.studio.pause(false) }
                switch result {
                case .failure(let error): self.error(error.localizedDescription)
                case .success(let doc):
                    guard !doc.boards.isEmpty else { self.error("找不到可顯示的畫板。"); return }
                    self.window.title = url.lastPathComponent
                    self.window.representedURL = url
                    self.home.isHidden = true
                    self.studio.isHidden = false
                    self.linkRequest?.cancel()
                    self.studio.onFrame = nil
                    self.studio.setDocument(doc)
                    if deferLinks && doc.linkCount > 0 {
                        self.studio.loadingLinks(0, doc.linkCount)
                        self.studio.onFrame = { [weak self] in
                            self?.studio.onFrame = nil
                            self?.pairLinks(doc)
                        }
                    }
                    #if UI_SMOKE
                    if self.studio.onFrame == nil {
                        self.studio.onFrame = { [weak self] in self?.capture() }
                    }
                    if let arg = ProcessInfo.processInfo.environment["IFV_UI_BOARD"], let index = Int(arg) {
                        self.studio.step(index - self.studio.board)
                    }
                    if ProcessInfo.processInfo.environment["IFV_UI_EXERCISE"] == "1" {
                        self.studio.list.exercise()
                        self.studio.paper.step(1.5)
                        self.studio.paper.fit()
                    }
                    #else
                    if !url.path.hasPrefix(Bundle.main.bundlePath + "/") {
                        NSDocumentController.shared.noteNewRecentDocumentURL(url)
                        self.updateRecents()
                    }
                    #endif
                }
            }
        }
        loading = task
        loader.async(execute: task)
    }
    // Wait for the embedded preview before decoding sibling assets. Cancellation
    // never synchronously calls AppKit while the native document lock is held.
    private func pairLinks(_ doc: NativeDocument) {
        let request = LinkRequest()
        linkRequest = request
        #if UI_SMOKE
        NSLog("First preview ready %.3f s, loading %d links", ProcessInfo.processInfo.systemUptime - started, doc.linkCount)
        #endif
        linker.async { [weak self] in
            doc.loadLinks(keepGoing: request.keepGoing, progress: { [weak self] completed, total in
                DispatchQueue.main.async { [weak self] in
                    guard let self, self.studio.doc === doc else { return }
                    self.studio.loadingLinks(completed, total)
                }
            })
            DispatchQueue.main.async { [weak self] in
                guard let self, self.studio.doc === doc else { return }
                self.studio.linksReady()
                #if UI_SMOKE
                NSLog("Links ready %.3f s, %d/%d", ProcessInfo.processInfo.systemUptime - self.started, doc.linkedCount, doc.linkCount)
                self.studio.onFrame = { [weak self] in self?.capture() }
                #endif
            }
        }
    }
    private func error(_ message: String) {
        #if UI_SMOKE
        NSLog("Viewer error: %@", message)
        exit(3)
        #else
        let dialog = NSAlert()
        dialog.messageText = "未能顯示圖稿"
        dialog.informativeText = message
        dialog.addButton(withTitle: "完成")
        dialog.beginSheetModal(for: window)
        #endif
    }

    #if UI_SMOKE
    // Test builds only. PaperView includes a readback of its actual GPU drawable.
    private func capture() {
        guard !captured, let file = ProcessInfo.processInfo.environment["IFV_UI_CAPTURE"] else { return }
        captured = true
        if started != 0 { NSLog("Final frame %.3f s", ProcessInfo.processInfo.systemUptime - started) }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [self] in
            NSLog("Viewport %@, board %d", studio.paper.rendererName, studio.board)
            studio.paper.needsDisplay = true
            surface.layoutSubtreeIfNeeded()
            surface.displayIfNeeded()
            guard let rep = surface.bitmapImageRepForCachingDisplay(in: surface.bounds) else { exit(4) }
            surface.cacheDisplay(in: surface.bounds, to: rep)
            guard let bytes = rep.representation(using: .png, properties: [:]) else { exit(5) }
            do { try bytes.write(to: URL(fileURLWithPath: file), options: .atomic) }
            catch { NSLog("Capture: %@", error.localizedDescription); exit(6) }
            exit(0)
        }
    }
    #endif
}
