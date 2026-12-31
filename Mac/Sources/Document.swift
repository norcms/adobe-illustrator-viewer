import Foundation
import CoreText
import PDFKit
import ImageIO
import UniformTypeIdentifiers

@_silgen_name("IFVDecode") private func decodeBytes(_ src: UnsafeRawPointer, _ len: Int, _ mode: Int32, _ out: UnsafeMutablePointer<UnsafeMutablePointer<UInt8>?>) -> Int

private func dictionary(_ obj: CGPDFDictionaryRef?, _ key: String) -> CGPDFDictionaryRef? {
    guard let obj else { return nil }
    var result: CGPDFDictionaryRef?
    return CGPDFDictionaryGetDictionary(obj, key, &result) ? result : nil
}
private func stream(_ obj: CGPDFDictionaryRef, _ key: String) -> Data? {
    var value: CGPDFStreamRef?
    guard CGPDFDictionaryGetStream(obj, key, &value), let value else { return nil }
    var format:CGPDFDataFormat = .raw
    return CGPDFStreamCopyData(value,&format) as Data?
}
private func unpack(_ data: Data) -> Data? {
    if data.starts(with: "%!PS".utf8) || data.starts(with: "%%".utf8) || data.starts(with:"%AI5_".utf8) { return data }
    let prefix = Data(data.prefix(120))
    let magic = Data([0x28,0xb5,0x2f,0xfd])
    let mode: Int32
    var start: Int
    if let r = prefix.range(of:magic) { start=r.lowerBound;mode=1 }
    else if let r=prefix.range(of:Data("CompressedData".utf8)) {
        start=r.upperBound;mode=0
        while start < prefix.count && [0,10,13,32].contains(prefix[start]) { start+=1 }
    } else if data.first == 0x78 {start=0; mode=0} else {return nil}
    return data.withUnsafeBytes { raw in
        var ptr: UnsafeMutablePointer<UInt8>?
        guard let addr=raw.baseAddress, raw.count>start else { return nil }
        let count=decodeBytes(addr.advanced(by:start),raw.count-start,mode,&ptr)
        guard let ptr, count>0 else { return nil }
        return Data(bytesNoCopy:ptr,count:count,deallocator:.free)
    }
}
private func encode(_ image:CGImage, asJPG:Bool=false) -> Data? {
    let buf=NSMutableData()
    let kind=asJPG ? UTType.jpeg.identifier : UTType.png.identifier
    guard let dest=CGImageDestinationCreateWithData(buf,kind as CFString,1,nil) else{return nil}
    CGImageDestinationAddImage(dest,image,[kCGImageDestinationLossyCompressionQuality:0.94] as CFDictionary)
    return CGImageDestinationFinalize(dest) ? buf as Data : nil
}
struct ReadFailure: LocalizedError {
    let message:String
    init(_ message:String){self.message=message}
    var errorDescription:String?{message}
}
final class Artwork {
    let id=UUID().uuidString.lowercased()
    let url: URL
    var fonts=[URL]()
    private func indexFonts() {
        let base=url.deletingLastPathComponent().resolvingSymlinksInPath()
        let fm=FileManager.default
        var names=[String:Int]()
        for dir in ["Fonts","Document fonts"] {
            let folder=base.appendingPathComponent(dir,isDirectory:true)
            guard folder.path==folder.resolvingSymlinksInPath().path,
                  let files=try? fm.contentsOfDirectory(at:folder,includingPropertiesForKeys:[.fileSizeKey,.isRegularFileKey],options:[.skipsHiddenFiles]) else{continue}
            for f in files.prefix(100){
                guard ["otf","ttf"].contains(f.pathExtension.lowercased()),f.path==f.resolvingSymlinksInPath().path,
                      let flags=try? f.resourceValues(forKeys:[.isRegularFileKey,.fileSizeKey]),
                      flags.isRegularFile==true,(flags.fileSize ?? 0)<64*1024*1024,
                      let descs=CTFontManagerCreateFontDescriptorsFromURL(f as CFURL) as? [CTFontDescriptor],
                      let descriptor=descs.first,
                      let name=CTFontDescriptorCopyAttribute(descriptor,kCTFontNameAttribute) as? String else{continue}
                names[name]=fonts.count
                fonts.append(f)
            }
        }
        info["fontIndex"]=names
    }
    var native:Data?
    var pdf:CGPDFDocument?
    var thumbnail:Data?
    var info:[String:Any]=[:]
    init(url:URL) throws {
        self.url=url
        let props=try url.resourceValues(forKeys:[.fileSizeKey,.isRegularFileKey])
        guard props.isRegularFile==true, let size=props.fileSize,size>0 else{throw ReadFailure("檔案空白或無法讀取。")}
        guard size<=1024*1024*1024 else{throw ReadFailure("檔案超過目前 1 GB 的讀取上限。")}
        let data=try Data(contentsOf:url,options:.mappedIfSafe)
        info=["name":url.lastPathComponent,"size":size,"id":id]
        if data.starts(with:"%!PS".utf8) {native=data}
        else if let provider=CGDataProvider(data:data as CFData),let doc=CGPDFDocument(provider) {
            guard doc.isUnlocked else{throw ReadFailure("檔案受密碼保護，無法讀取。")}
            var pdfLayers=[String]()
            if let optional=dictionary(doc.catalog,"OCProperties") {
                var list:CGPDFArrayRef?
                if CGPDFDictionaryGetArray(optional,"OCGs",&list),let list {
                    for n in 0..<min(20000,CGPDFArrayGetCount(list)){
                        var item:CGPDFDictionaryRef?, str:CGPDFStringRef?
                        if CGPDFArrayGetDictionary(list,n,&item),let item,
                           CGPDFDictionaryGetString(item,"Name",&str),let str,
                           let label=CGPDFStringCopyTextString(str) {
                            pdfLayers.append(label as String)
                        }
                    }
                }
            }
            info["pdfLayers"]=pdfLayers
            guard doc.numberOfPages>0 else{throw ReadFailure("沒有可讀取的頁面。")}
            for idx in 1...min(doc.numberOfPages,32) {
                guard let pg=doc.page(at:idx),
                      let pv=dictionary(dictionary(dictionary(pg.dictionary,"PieceInfo"),"Illustrator"),"Private") else{continue}
                var joined=Data()
                for n in 1...65536 {
                    guard let block=stream(pv,"AIPrivateData\(n)") else{break}
                    if joined.count+block.count > 384*1024*1024 {joined.removeAll();break}
                    joined.append(block)
                }
                if !joined.isEmpty, let decoded=unpack(joined) {native=decoded;break}
            }
            if let cat=doc.catalog,let xmp=stream(cat,"Metadata"), xmp.count<12_000_000,let txt=String(data:xmp,encoding:.utf8),
               let r=txt.range(of:"<xmpGImg:image>"),let end=txt.range(of:"</xmpGImg:image>",range:r.upperBound..<txt.endIndex) {
                let encoded=String(txt[r.upperBound..<end.lowerBound]).replacingOccurrences(of:"&#xA;",with:"").replacingOccurrences(of:"&#xD;",with:"")
                thumbnail=Data(base64Encoded:encoded,options:.ignoreUnknownCharacters)
            }
            let firstText=PDFDocument(data:data)?.page(at:0)?.string ?? ""
            let notice=firstText.lowercased().split(whereSeparator:{$0.isWhitespace}).joined(separator:" ").contains("saved without pdf content")
            if !notice {
                pdf=doc
                var pages=[[Double]]()
                for n in 1...min(1000,doc.numberOfPages) {
                    if let pg=doc.page(at:n) {
                        let rect=pg.getBoxRect(.cropBox)
                        let flip=pg.rotationAngle % 180 != 0
                        pages.append(flip ? [rect.height,rect.width] : [rect.width,rect.height])
                    }
                }
                info["pages"]=pages
            }
        }
        if native != nil {indexFonts()}
        info["native"]=native != nil
        info["thumbnail"]=thumbnail != nil
        guard pdf != nil || native != nil || thumbnail != nil else {throw ReadFailure("未能辨認這個版本的 AI 資料，亦找不到可用的 PDF 頁面或縮圖。")}
    }
    func pdfPage(number:Int, pixels:Int)->Data? {
        guard let pdf,number>=1,number<=pdf.numberOfPages, let page=pdf.page(at:number) else{return nil}
        let rect=page.getBoxRect(.cropBox)
        let rot=page.rotationAngle % 180 != 0
        let length=max(rect.width,rect.height)
        guard length.isFinite,rect.width>0,rect.height>0,length>0 else{return nil}
        let factor=CGFloat(min(5000,max(64,pixels)))/length
        let w=max(1,Int((rot ? rect.height:rect.width)*factor))
        let h=max(1,Int((rot ? rect.width:rect.height)*factor))
        guard let ctx=CGContext(data:nil,width:w,height:h,bitsPerComponent:8,bytesPerRow:0,space:CGColorSpaceCreateDeviceRGB(),bitmapInfo:CGImageAlphaInfo.premultipliedLast.rawValue) else{return nil}
        let bounds=CGRect(x:0,y:0,width:w,height:h)
        ctx.setFillColor(gray:1,alpha:1);ctx.fill(bounds)
        // CGPDFPage's aspect-fit routine never enlarges a page. Apply our
        // own scale after calculating page rotation and crop translation in points.
        let pageRect=CGRect(x:0,y:0,width:rot ? rect.height:rect.width,height:rot ? rect.width:rect.height)
        ctx.scaleBy(x:CGFloat(w)/pageRect.width,y:CGFloat(h)/pageRect.height)
        ctx.concatenate(page.getDrawingTransform(.cropBox,rect:pageRect,rotate:0,preserveAspectRatio:true))
        ctx.drawPDFPage(page)
        guard let img=ctx.makeImage() else{return nil}
        return encode(img)
    }
    // Resolve only matching files directly inside the package's sibling Links folder.
    func link(_ name:String,pixels:Int) -> Data? {
        let limit=max(128,min(pixels,3200))
        let folder=url.deletingLastPathComponent().resolvingSymlinksInPath().appendingPathComponent("Links",isDirectory:true)
        let file=folder.appendingPathComponent(name)
        guard !name.isEmpty,name.count<256,!name.hasPrefix("."),!name.contains("/"),!name.contains("\\"),!name.contains("\0"),
              ["eps","psd","png","tif","tiff","jpeg","jpg","webp","heic"].contains(file.pathExtension.lowercased()),
              folder.resolvingSymlinksInPath().path == folder.path,
              file.resolvingSymlinksInPath().path == file.path,
              let p=try? file.resourceValues(forKeys:[.isRegularFileKey,.fileSizeKey]),p.isRegularFile==true,(p.fileSize ?? 0)<1024*1024*1024 else{return nil}
        if file.pathExtension.lowercased()=="eps"{
            guard let image=EmbeddedEPS.image(file:file,pixels:limit) else{return nil}
            return encode(image,asJPG:true)
        }
        guard let src=CGImageSourceCreateWithURL(file as CFURL,nil) else{return nil}
        let opts=[kCGImageSourceCreateThumbnailFromImageAlways:true,kCGImageSourceThumbnailMaxPixelSize:limit,kCGImageSourceCreateThumbnailWithTransform:true] as CFDictionary
        guard let img=CGImageSourceCreateThumbnailAtIndex(src,0,opts) else{return nil}
        let opaque=[CGImageAlphaInfo.none,.noneSkipFirst,.noneSkipLast].contains(img.alphaInfo)
        return encode(img,asJPG:opaque)
    }
}
