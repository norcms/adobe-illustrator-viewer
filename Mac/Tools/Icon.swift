import Foundation
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers
let root=URL(fileURLWithPath:"work/mac/Viewer.iconset")
try FileManager.default.createDirectory(at:root,withIntermediateDirectories:true)
func color(_ h:Int)->CGColor {CGColor(red:CGFloat(h>>16)/255,green:CGFloat(h>>8&255)/255,blue:CGFloat(h&255)/255,alpha:1)}
let space=CGColorSpaceCreateDeviceRGB()
for size in [16,32,128,256,512]{
    for mul in [1,2]{
        let px=size*mul
        let c=CGContext(data:nil,width:px,height:px,bitsPerComponent:8,bytesPerRow:0,space:space,bitmapInfo:CGImageAlphaInfo.premultipliedLast.rawValue)!
        let f=CGFloat(px)/1024
        c.scaleBy(x:f,y:f)
        let rect=CGRect(x:85,y:85,width:854,height:854)
        let base=CGPath(roundedRect:rect,cornerWidth:198,cornerHeight:198,transform:nil)
        c.saveGState()
        c.setShadow(offset:CGSize(width:0,height:-12*f),blur:22*f,color:CGColor(gray:0,alpha:0.32))
        c.addPath(base);c.fillPath();c.restoreGState()
        func gradient(_ path:CGPath,_ top:Int,_ bottom:Int){
            c.saveGState();c.addPath(path);c.clip()
            let r=path.boundingBox
            let g=CGGradient(colorsSpace:space,colors:[color(top),color(bottom)] as CFArray,locations:nil)!
            c.drawLinearGradient(g,start:CGPoint(x:r.midX,y:r.maxY),end:CGPoint(x:r.midX,y:r.minY),options:[])
            c.restoreGState()
        }
        gradient(base,0x38374d,0x191a23)
        c.setStrokeColor(color(0x5f5e76));c.addPath(base);c.setLineWidth(3);c.strokePath()
        func sheet(_ y:CGFloat,_ w:CGFloat,_ t:Int,_ b:Int){
            let p=CGMutablePath()
            p.move(to:CGPoint(x:512-w,y:y));p.addLine(to:CGPoint(x:512,y:y+w*0.51))
            p.addLine(to:CGPoint(x:512+w,y:y));p.addLine(to:CGPoint(x:512,y:y-w*0.51));p.closeSubpath()
            c.addPath(p);c.setLineWidth(33);c.setLineJoin(.round);c.setStrokeColor(color(0x252431));c.strokePath()
            gradient(p,t,b)
        }
        sheet(362,330,0x9786ff,0x6a54ed)
        sheet(508,330,0xeeeaff,0x9f90ff)
        sheet(654,330,0xffffff,0xd6cdff)
        let path=CGMutablePath()
        path.move(to:CGPoint(x:322,y:624));path.addCurve(to:CGPoint(x:701,y:684),control1:CGPoint(x:444,y:784),control2:CGPoint(x:560,y:534))
        c.setLineWidth(16);c.addPath(path);c.setStrokeColor(color(0x7761e8));c.strokePath()
        for (x,y) in [(322,624),(701,684)] {c.setFillColor(color(0x6e56e2));c.fill(CGRect(x:x-23,y:y-23,width:46,height:46))}
        let file=root.appendingPathComponent("icon_\(size)x\(size)"+(mul==2 ? "@2x":"")+".png")
        let dest=CGImageDestinationCreateWithURL(file as CFURL,UTType.png.identifier as CFString,1,nil)!
        CGImageDestinationAddImage(dest,c.makeImage()!,nil)
        precondition(CGImageDestinationFinalize(dest))
    }
}
// Each ICNS element carries one PNG, with a big-endian length including the header.
func entry(_ tag:String, _ payload:Data)->Data {
    var n=UInt32(payload.count+8).bigEndian
    var part=Data(tag.utf8)
    withUnsafeBytes(of:&n){part.append(contentsOf:$0)}
    part.append(payload)
    return part
}
var stream=Data()
for (key,sz) in [("icp4","16x16"),("icp5","32x32"),("ic11","16x16@2x"),("ic12","32x32@2x"),("ic07","128x128"),("ic08","256x256"),("ic09","512x512"),("ic13","128x128@2x"),("ic14","256x256@2x"),("ic10","512x512@2x")]{
    stream.append(entry(key,try Data(contentsOf:root.appendingPathComponent("icon_"+sz+".png"))))
}
try entry("icns",stream).write(to:URL(fileURLWithPath:"work/mac/Viewer.icns"))
