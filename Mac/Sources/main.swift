import Cocoa
import WebKit
import UniformTypeIdentifiers

final class Surface:WKWebView {
    var onDrop: ((URL)->Void)?
    private func file(_ sender:NSDraggingInfo)->URL? {
        guard let urls=sender.draggingPasteboard.readObjects(forClasses:[NSURL.self],options:[.urlReadingFileURLsOnly:true]) as? [URL] else{return nil}
        return urls.first
    }
    override func draggingEntered(_ sender:NSDraggingInfo)->NSDragOperation {
        guard file(sender) != nil else{return []}
        evaluateJavaScript("document.body.classList.add('dragging')")
        return .copy
    }
    override func draggingUpdated(_ sender:NSDraggingInfo)->NSDragOperation {file(sender)==nil ? []:.copy}
    override func draggingExited(_ sender:NSDraggingInfo?) {evaluateJavaScript("document.body.classList.remove('dragging')")}
    override func prepareForDragOperation(_ sender:NSDraggingInfo)->Bool {file(sender) != nil}
    override func performDragOperation(_ sender:NSDraggingInfo)->Bool{
        evaluateJavaScript("document.body.classList.remove('dragging')")
        if let url=file(sender){onDrop?(url);return true}
        return false
    }
}
final class Host:NSObject, NSApplicationDelegate, WKScriptMessageHandler, WKURLSchemeHandler, WKNavigationDelegate {
    var window:NSWindow!
    var view:Surface!
    var ready=false
    var queued:URL?
    var current:Artwork?
    var pending:Artwork?
    var recentMenu=NSMenu(title:"最近開啟")
    var generation=0
    let tasks=DispatchQueue(label:"local.illustratorfileviewer.reader",qos:.userInitiated)
    var active=Set<ObjectIdentifier>()
    func applicationDidFinishLaunching(_ notification:Notification){
        NSApp.setActivationPolicy(.regular)
        NSApp.appearance=NSAppearance(named:.darkAqua)
        prepareMenu()
        let config=WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        // Do not suspend a partially loaded document when another window
        // covers the viewer. Let the OS throttle idle previews in production.
        if #available(macOS 14.0, *) {
            #if SMOKE
            config.preferences.inactiveSchedulingPolicy = .none
            #else
            config.preferences.inactiveSchedulingPolicy = .throttle
            #endif
        }
        config.setURLSchemeHandler(self,forURLScheme:"ifviewer")
        config.userContentController.add(self,name:"app")
        view=Surface(frame:.zero,configuration:config)
        view.navigationDelegate=self
        view.onDrop={ [weak self] url in self?.open(url)}
        view.registerForDraggedTypes([.fileURL])
        view.underPageBackgroundColor=NSColor(calibratedWhite:0.13,alpha:1)
        let visible=NSScreen.main?.visibleFrame ?? NSRect(x:0,y:0,width:1280,height:800)
        let size=NSSize(width:min(1440,visible.width*0.93),height:min(980,visible.height*0.9))
        window=NSWindow(contentRect:NSRect(origin:.zero,size:size),styleMask:[.titled,.closable,.miniaturizable,.resizable],backing:.buffered,defer:false)
        window.center()
        window.title="Illustrator File Viewer"
        window.minSize=NSSize(width:790,height:540)
        window.isReleasedWhenClosed=false
        window.contentView=view
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps:true)
        if queued==nil,let arg=CommandLine.arguments.dropFirst().first, !arg.hasPrefix("-") {queued=URL(fileURLWithPath:arg)}
        view.load(URLRequest(url:URL(string:"ifviewer://app/index.html")!))
        #if SMOKE
        DispatchQueue.main.asyncAfter(deadline:.now()+135){ NSLog("Test timed out"); exit(2) }
        #endif
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender:NSApplication)->Bool{true}
    func application(_ sender:NSApplication,openFiles filenames:[String]){
        if let first=filenames.first {open(URL(fileURLWithPath:first))}
        sender.reply(toOpenOrPrint:.success)
    }
    func prepareMenu(){
        let bar=NSMenu()
        func menu(_ title:String)->NSMenu {
            let root=NSMenuItem()
            let menu=NSMenu(title:title)
            bar.addItem(root);root.submenu=menu;return menu
        }
        let app=menu("Illustrator File Viewer")
        app.addItem(withTitle:"關於 Illustrator File Viewer",action:#selector(NSApplication.orderFrontStandardAboutPanel(_:)),keyEquivalent:"")
        app.addItem(.separator())
        app.addItem(withTitle:"隱藏 Illustrator File Viewer",action:#selector(NSApplication.hide(_:)),keyEquivalent:"h")
        app.addItem(withTitle:"結束 Illustrator File Viewer",action:#selector(NSApplication.terminate(_:)),keyEquivalent:"q")
        let f=menu("檔案")
        f.addItem(withTitle:"開啟⋯",action:#selector(choose),keyEquivalent:"o").target=self
        f.addItem(withTitle:"開啟資料夾⋯",action:#selector(chooseFolder),keyEquivalent:"O").target=self
        let recent=NSMenuItem(title:"最近開啟",action:nil,keyEquivalent:"")
        recent.submenu=recentMenu;f.addItem(recent);updateRecents()
        f.addItem(withTitle:"在 Finder 顯示",action:#selector(revealFile),keyEquivalent:"").target=self
        f.addItem(withTitle:"重新載入",action:#selector(refresh),keyEquivalent:"r").target=self
        f.addItem(.separator())
        f.addItem(withTitle:"關閉視窗",action:#selector(NSWindow.performClose(_:)),keyEquivalent:"w")
        let edit=menu("編輯")
        for (name,key,action) in [("還原","z","undo:"),("剪下","x","cut:"),("複製","c","copy:"),("貼上","v","paste:"),("全選","a","selectAll:")] {
            edit.addItem(withTitle:name,action:NSSelectorFromString(action),keyEquivalent:key)
        }
        let v=menu("顯示")
        for (name,key,cmd) in [("搜尋圖層及物件","f","find"),("符合視窗","0","fit"),("實際大小","1","actual"),("放大","=","in"),("縮小","-","out"),("上個畫板","[","prev"),("下個畫板","]","next"),("顯示或隱藏側欄","\\","panel")]{
            let item=v.addItem(withTitle:name,action:#selector(command(_:)),keyEquivalent:key)
            item.target=self;item.representedObject=cmd
        }
        NSApp.mainMenu=bar
    }
    @objc func command(_ item:NSMenuItem){if let key=item.representedObject as? String{send("command",key)}}
    @objc func refresh(){if let src=current?.url{open(src)}else{choose()}}
    @objc func choose(){
        let p=NSOpenPanel();p.canChooseDirectories=false;p.allowsMultipleSelection=false
        p.allowedContentTypes=["ai","ait","eps","pdf"].compactMap{UTType(filenameExtension:$0)}
        p.allowsOtherFileTypes=true
        p.beginSheetModal(for:window){[weak self] r in if r == .OK,let url=p.url{self?.open(url)}}
    }
    @objc func chooseFolder(){
        let p=NSOpenPanel()
        p.canChooseFiles=false;p.canChooseDirectories=true;p.allowsMultipleSelection=false
        p.beginSheetModal(for:window){[weak self] r in if r == .OK,let url=p.url{self?.open(url)}}
    }
    @objc func revealFile(){
        if let file=current?.url {NSWorkspace.shared.activateFileViewerSelecting([file])}
    }
    func updateRecents(){
        recentMenu.removeAllItems()
        for url in NSDocumentController.shared.recentDocumentURLs.prefix(10) where url.isFileURL {
            let item=recentMenu.addItem(withTitle:url.lastPathComponent,action:#selector(openRecent(_:)),keyEquivalent:"")
            item.toolTip=url.path;item.target=self;item.representedObject=url
        }
        if recentMenu.items.isEmpty{recentMenu.addItem(withTitle:"未有記錄",action:nil,keyEquivalent:"")}
        recentMenu.addItem(.separator())
        recentMenu.addItem(withTitle:"清除記錄",action:#selector(clearRecent),keyEquivalent:"").target=self
    }
    @objc func openRecent(_ item:NSMenuItem){if let url=item.representedObject as? URL {open(url)}}
    @objc func clearRecent(){NSDocumentController.shared.clearRecentDocuments(nil);updateRecents()}
    func openFolder(_ url:URL){
        let files=((try? FileManager.default.contentsOfDirectory(at:url,includingPropertiesForKeys:[.isRegularFileKey,.isSymbolicLinkKey],options:[.skipsHiddenFiles])) ?? []).filter{
            guard ["ai","ait","pdf","eps"].contains($0.pathExtension.lowercased()),
                let flags=try? $0.resourceValues(forKeys:[.isRegularFileKey,.isSymbolicLinkKey]) else{return false}
            return flags.isRegularFile==true && flags.isSymbolicLink != true
        }.sorted{$0.lastPathComponent.localizedStandardCompare($1.lastPathComponent) == .orderedAscending}
        let ai=files.filter{["ai","ait"].contains($0.pathExtension.lowercased())}
        let choices=ai.isEmpty ? files:ai
        if choices.isEmpty {send("error","這個資料夾內找不到可檢視的圖稿。");return}
        if choices.count==1 {open(choices[0]);return}
        let sheet=NSAlert();sheet.messageText="選擇圖稿"
        let list=NSPopUpButton(frame:NSRect(x:0,y:0,width:340,height:28))
        list.addItems(withTitles:choices.map{$0.lastPathComponent})
        sheet.accessoryView=list;sheet.addButton(withTitle:"開啟");sheet.addButton(withTitle:"取消")
        sheet.beginSheetModal(for:window){[weak self] response in
            if response == .alertFirstButtonReturn,choices.indices.contains(list.indexOfSelectedItem){self?.open(choices[list.indexOfSelectedItem])}
        }
    }
    func send(_ action:String,_ value:Any){
        let obj:[String:Any]=["action":action,"value":value]
        guard let raw=try? JSONSerialization.data(withJSONObject:obj),let json=String(data:raw,encoding:.utf8) else{return}
        view.evaluateJavaScript("window.receive(\(json));void 0"){_,err in if let err{NSLog("%@",err.localizedDescription)}}
    }
    func open(_ url:URL){
        guard ready else{queued=url;return}
        if (try? url.resourceValues(forKeys:[.isDirectoryKey]))?.isDirectory==true {openFolder(url);return}
        generation+=1
        pending=nil
        let token=generation
        send("loading",url.lastPathComponent)
        tasks.async {
            let result=Result {try Artwork(url:url)}
            DispatchQueue.main.async {
                guard token==self.generation else{return}
                switch result{
                case .success(let file):
                    self.pending=file
                    self.send("document",file.info)
                case .failure(let error):
                    self.send("error",error.localizedDescription)
                }
            }
        }
    }
    func userContentController(_ controller:WKUserContentController,didReceive message:WKScriptMessage){
        guard message.frameInfo.isMainFrame,let m=message.body as? [String:Any],let a=m["action"] as? String else{return}
        switch a{
        case "ready":
            ready=true
            if let url=queued {queued=nil;open(url)}
        case "open":choose()
        case "folder":chooseFolder()
        case "sample":
            if let file=Bundle.main.url(forResource:"Seaside",withExtension:"ai"){open(file)}
        case "cancel":
            generation+=1; pending=nil
        case "close":
            generation+=1;pending=nil;current=nil
            window.title="Illustrator File Viewer";window.representedURL=nil
        case "displayed":
            if let file=pending,file.id==m["text"] as? String {
                current=file;pending=nil
                tasks.async { file.native=nil }
                window.title="Illustrator File Viewer  —  "+file.url.lastPathComponent
                window.representedURL=file.url
                #if !SMOKE
                if !file.url.path.hasPrefix(Bundle.main.bundlePath+"/"){
                    NSDocumentController.shared.noteNewRecentDocumentURL(file.url);updateRecents()
                }
                #endif
            }
        case "reveal":revealFile()
        case "copy":
            if let t=m["text"] as? String {NSPasteboard.general.clearContents(); NSPasteboard.general.setString(t,forType:.string)}
        case "reload":refresh()
        case "log":NSLog("Illustrator File Viewer %@",String(describing:m["text"] ?? ""))
        #if SMOKE
        case "report":testReport(m)
        #endif
        default:break
        }
    }
    func webView(_ webView:WKWebView,decidePolicyFor action:WKNavigationAction,decisionHandler:@escaping (WKNavigationActionPolicy)->Void){
        let url=action.request.url
        decisionHandler(url?.scheme=="ifviewer" && url?.host=="app" ? .allow:.cancel)
    }
    func webViewWebContentProcessDidTerminate(_ webView:WKWebView){
        #if SMOKE
        NSLog("IFV web content terminated");exit(7)
        #else
        generation+=1;ready=false;current=nil;pending=nil;window.title="Illustrator File Viewer";window.representedURL=nil;webView.reload()
        #endif
    }
    func webView(_ webView:WKWebView,stop task:WKURLSchemeTask){active.remove(ObjectIdentifier(task))}
    func webView(_ webView:WKWebView,start task:WKURLSchemeTask){
        guard let url=task.request.url, url.host=="app" else{task.didFailWithError(URLError(.badURL));return}
        let id=ObjectIdentifier(task);active.insert(id)
        let parts=url.pathComponents
        let doc=parts.count>1 && parts[1]==pending?.id ? pending:current
        tasks.async {
            var content:Data?,mime="application/octet-stream"
            if parts.count==2,let type=["index.html":"text/html","ui.js":"application/javascript","parse.js":"application/javascript","style.css":"text/css","bridge.js":"application/javascript","print.rgb":"application/octet-stream","scene.svg":"image/svg+xml","icon.svg":"image/svg+xml"][parts[1]],let base=Bundle.main.resourceURL{
                content=try? Data(contentsOf:base.appendingPathComponent(parts[1]));mime=type
            } else if let doc,parts.count>=3,parts[1]==doc.id {
                switch parts[2] {
                case "font" where parts.count==4:
                    if let i=Int(parts[3]),doc.fonts.indices.contains(i){
                        let file=doc.fonts[i]
                        content=try? Data(contentsOf:file,options:.mappedIfSafe)
                        mime=file.pathExtension.lowercased()=="otf" ? "font/otf":"font/ttf"
                    }
                case "data":content=doc.native
                case "thumbnail":content=doc.thumbnail;mime="image/jpeg"
                case "page" where parts.count==5:
                    content=doc.pdfPage(number:Int(parts[3]) ?? 0,pixels:Int(parts[4]) ?? 0);mime="image/png"
                case "link" where parts.count==5:
                    content=doc.link(parts[4],pixels:Int(parts[3]) ?? 1200);mime=content?.first==0xff ? "image/jpeg":"image/png"
                case "ink" where parts.count==5:
                    content=doc.inkData(parts[4],pixels:Int(parts[3]) ?? 1200)
                default:break
                }
            }
            let payload=content, type=mime
            DispatchQueue.main.async {
                guard self.active.remove(id) != nil else{return}
                guard let data=payload else{task.didFailWithError(URLError(.fileDoesNotExist));return}
                task.didReceive(URLResponse(url:url,mimeType:type,expectedContentLength:data.count,textEncodingName:type.hasPrefix("text/") ? "utf-8":nil))
                task.didReceive(data);task.didFinish()
            }
        }
    }
}
let application=NSApplication.shared
let host=Host()
application.delegate=host
application.run()
