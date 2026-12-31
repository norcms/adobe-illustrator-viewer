#if SMOKE
import Cocoa
import WebKit
extension Host {
    func testReport(_ msg:[String:Any]){
        print("DATA",msg["text"] ?? "-")
        let mode=ProcessInfo.processInfo.environment["LP_TEST"] ?? "real"
        var scripts=[
            "document.querySelector('#loading').hidden=true",
            "document.querySelector('#next').click()",
            "document.querySelector('#tree .layer .eye')?.click()",
            "document.querySelector('#reset').click();document.querySelector('[data-tab=text]').click();const q=document.querySelector('#query');q.value=document.querySelector('#tree .row.text .title')?.textContent.trim().slice(0,3)||'';q.dispatchEvent(new Event('input'));document.querySelector('#tree .row')?.click()",
            "document.querySelector('#details .actions button')?.click()"
        ]
        if mode=="boards", let report=msg["text"] as? [String:Any], let count=report["boards"] as? Int {
            scripts=(0..<min(count,1000)).map{"document.querySelector('#loading').hidden=true;document.querySelectorAll('#film button')[\($0)]?.click()"}
        }
        func next(_ step:Int) {
            if step>=(mode=="real" || mode=="boards" ? scripts.count:1){NSApp.terminate(nil);return}
            view.evaluateJavaScript("(function(){\(scripts[step]);return document.querySelector('#counter').textContent+' | '+document.querySelectorAll('#tree .row').length+' | '+document.querySelector('#details').innerText})()"){result,error in
                print(step,result ?? "nil",error ?? "")
                DispatchQueue.main.asyncAfter(deadline:.now()+0.6) {
                    let opts=WKSnapshotConfiguration()
                    opts.snapshotWidth=NSNumber(value:1180)
                    self.view.takeSnapshot(with:opts){ image,err in
                        if let tiff=image?.tiffRepresentation,let bmp=NSBitmapImageRep(data:tiff),let png=bmp.representation(using:.png,properties:[:]) {
                            let file=URL(fileURLWithPath:FileManager.default.currentDirectoryPath).appendingPathComponent("work/\(mode)-\(step).png")
                            try? png.write(to:file)
                        }else{print(err ?? "no image")}
                        next(step+1)
                    }
                }
            }
        }
        next(0)
    }
}
#endif
