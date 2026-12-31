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
    var generation=0
    let tasks=DispatchQueue(label:"local.layerpeek.reader",qos:.userInitiated)
    var active=Set<ObjectIdentifier>()
    func applicationDidFinishLaunching(_ notification:Notification){
        NSApp.setActivationPolicy(.regular)
        NSApp.appearance=NSAppearance(named:.darkAqua)
        prepareMenu()
        let config=WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.setURLSchemeHandler(self,forURLScheme:"layerpeek")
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
        window.title="LayerPeek"
        window.minSize=NSSize(width:790,height:540)
        window.isReleasedWhenClosed=false
        window.contentView=view
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps:true)
        if let arg=CommandLine.arguments.dropFirst().first, !arg.hasPrefix("-") {queued=URL(fileURLWithPath:arg)}
        view.load(URLRequest(url:URL(string:"layerpeek://app/index.html")!))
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
        let app=menu("LayerPeek")
        app.addItem(withTitle:"關於 LayerPeek",action:#selector(NSApplication.orderFrontStandardAboutPanel(_:)),keyEquivalent:"")
        app.addItem(.separator())
        app.addItem(withTitle:"隱藏 LayerPeek",action:#selector(NSApplication.hide(_:)),keyEquivalent:"h")
        app.addItem(withTitle:"結束 LayerPeek",action:#selector(NSApplication.terminate(_:)),keyEquivalent:"q")
        let f=menu("檔案")
        f.addItem(withTitle:"開啟⋯",action:#selector(choose),keyEquivalent:"o").target=self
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
    func send(_ action:String,_ value:Any){
        let obj:[String:Any]=["action":action,"value":value]
        guard let raw=try? JSONSerialization.data(withJSONObject:obj),let json=String(data:raw,encoding:.utf8) else{return}
        view.evaluateJavaScript("window.receive(\(json));void 0"){_,err in if let err{NSLog("%@",err.localizedDescription)}}
    }
    func open(_ url:URL){
        guard ready else{queued=url;return}
        generation+=1
        let token=generation
        send("loading",url.lastPathComponent)
        tasks.async {
            let result=Result {try Artwork(url:url)}
            DispatchQueue.main.async {
                guard token==self.generation else{return}
                switch result{
                case .success(let file):
                    self.current=file
                    self.window.title="LayerPeek  —  "+url.lastPathComponent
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
        case "copy":
            if let t=m["text"] as? String {NSPasteboard.general.clearContents(); NSPasteboard.general.setString(t,forType:.string)}
        case "reload":refresh()
        case "log":NSLog("LayerPeek %@",String(describing:m["text"] ?? ""))
        #if SMOKE
        case "report":testReport(m)
        #endif
        default:break
        }
    }
    func webView(_ webView:WKWebView,decidePolicyFor action:WKNavigationAction,decisionHandler:@escaping (WKNavigationActionPolicy)->Void){
        let url=action.request.url
        decisionHandler(url?.scheme=="layerpeek" && url?.host=="app" ? .allow:.cancel)
    }
    func webViewWebContentProcessDidTerminate(_ webView:WKWebView){
        ready=false;current=nil;webView.reload()
    }
    func webView(_ webView:WKWebView,stop task:WKURLSchemeTask){active.remove(ObjectIdentifier(task))}
    func webView(_ webView:WKWebView,start task:WKURLSchemeTask){
        guard let url=task.request.url, url.host=="app" else{task.didFailWithError(URLError(.badURL));return}
        let id=ObjectIdentifier(task);active.insert(id)
        let parts=url.pathComponents
        let doc=current
        tasks.async {
            var content:Data?,mime="application/octet-stream"
            if parts.count==2,let type=["index.html":"text/html","ui.js":"application/javascript","parse.js":"application/javascript","style.css":"text/css"][parts[1]],let base=Bundle.main.resourceURL{
                content=try? Data(contentsOf:base.appendingPathComponent(parts[1]));mime=type
            } else if let doc,parts.count>=3,parts[1]==doc.id {
                switch parts[2] {
                case "data":content=doc.native
                case "thumbnail":content=doc.thumbnail;mime="image/jpeg"
                case "page" where parts.count==5:
                    content=doc.pdfPage(number:Int(parts[3]) ?? 0,pixels:Int(parts[4]) ?? 0);mime="image/png"
                case "link" where parts.count==5:
                    content=doc.link(parts[4],pixels:Int(parts[3]) ?? 1200);mime=content?.first==0xff ? "image/jpeg":"image/png"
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
