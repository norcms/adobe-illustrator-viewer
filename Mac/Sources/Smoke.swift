#if SMOKE
import Cocoa
import WebKit
extension Host {
    func testReport(_ msg:[String:Any]){
        guard let report=msg["text"] as? [String:Any],let count=report["boards"] as? Int else {print("Error",msg);exit(1)}
        print(report)
        let test=ProcessInfo.processInfo.environment["IFV_TEST"] ?? "check"
        let dir=URL(fileURLWithPath:FileManager.default.currentDirectoryPath).appendingPathComponent("work/mac/tests/"+test)
        try! FileManager.default.createDirectory(at:dir,withIntermediateDirectories:true)
        try! JSONSerialization.data(withJSONObject:report).write(to:dir.appendingPathComponent("info.json"))
        func next(_ step:Int){
            guard step<count && (test=="one"||test=="two") else {NSApp.terminate(nil);return}
            self.view.evaluateJavaScript("window.renderForCheck(\(step))"){value,error in
                guard let png=value as? String,let data=Data(base64Encoded:png) else {print(error ?? "missing png");exit(2)}
                try! data.write(to:dir.appendingPathComponent(String(format:"%02d.png",step+1)))
                next(step+1)
            }
        }
        func snapshot(_ label:String,_ done:@escaping ()->Void){
            let opts=WKSnapshotConfiguration();opts.snapshotWidth=1140
            DispatchQueue.main.asyncAfter(deadline:.now()+0.55) {
                self.view.takeSnapshot(with:opts){im,err in
                    guard let t=im?.tiffRepresentation,let p=NSBitmapImageRep(data:t)?.representation(using:.png,properties:[:]) else{exit(3)}
                    try! p.write(to:dir.appendingPathComponent(label+".png"));done()
                }
            }
        }
        snapshot("window") {
            if test=="sample"{
                self.view.evaluateJavaScript("document.querySelector('#tree .layer .eye')?.click();document.querySelector('#next').click();document.querySelector('#reset').click()") {_,_ in snapshot("changed"){next(0)} }
            }else{next(0)}
        }
    }
}
#endif
