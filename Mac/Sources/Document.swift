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
    #if RUST_CORE
    // The v2 engine owns bounded Zstandard and zlib decompression.
    return data
    #else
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
    #endif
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
    private func validatedLink(_ name:String) -> URL? {
        guard !name.isEmpty,name.count<256,!name.hasPrefix("."),!name.contains("/"),!name.contains("\\"),!name.contains("\0") else{return nil}
        let folder=url.deletingLastPathComponent().resolvingSymlinksInPath().appendingPathComponent("Links",isDirectory:true)
        let file=folder.appendingPathComponent(name)
        guard ["eps","psd","png","tif","tiff","jpeg","jpg","webp","heic"].contains(file.pathExtension.lowercased()),
              folder.resolvingSymlinksInPath().path == folder.path,
              file.resolvingSymlinksInPath().path == file.path,
              let p=try? file.resourceValues(forKeys:[.isRegularFileKey,.fileSizeKey]),p.isRegularFile==true,
              let size=p.fileSize,size>0,size<1024*1024*1024 else{return nil}
        return file
    }
    func link(_ name:String,pixels:Int) -> Data? {
        guard let img=linkImage(name,pixels:pixels) else{return nil}
        let opaque=[CGImageAlphaInfo.none,.noneSkipFirst,.noneSkipLast].contains(img.alphaInfo)
        return encode(img,asJPG:opaque)
    }
    func linkImage(_ name:String,pixels:Int) -> CGImage? {
        guard let file=validatedLink(name) else{return nil}
        let limit=max(128,min(pixels,3200))
        if file.pathExtension.lowercased()=="eps"{
            guard let image=EmbeddedEPS.image(file:file,pixels:limit) else{return nil}
            return image
        }
        if Self.unspecifiedExtraSample(file),
           let (image,w,h)=Self.plateSource(file,pixels:limit,skipExtra:true,forDisplay:true),
           let space=CGColorSpace(name:CGColorSpace.sRGB),
           let ctx=CGContext(data:nil,width:w,height:h,bitsPerComponent:8,bytesPerRow:0,
                             space:space,bitmapInfo:CGImageAlphaInfo.noneSkipLast.rawValue) {
            ctx.interpolationQuality = .high
            ctx.draw(image,in:CGRect(x:0,y:0,width:w,height:h))
            if let preview=ctx.makeImage(){return preview}
        }
        guard let src=CGImageSourceCreateWithURL(file as CFURL,nil) else{return nil}
        let opts=[kCGImageSourceCreateThumbnailFromImageAlways:true,kCGImageSourceThumbnailMaxPixelSize:limit,kCGImageSourceCreateThumbnailWithTransform:true] as CFDictionary
        guard let img=CGImageSourceCreateThumbnailAtIndex(src,0,opts) else{return nil}
        return img
    }

    // ImageIO can interpret a fifth, unspecified TIFF sample as transparency.
    // Read the primary IFD directly because the TIFF dictionary omits tag 338.
    // Only accept a single inline SHORT explicitly set to 0. Values 1 and 2
    // represent real associated and unassociated alpha respectively.
    private static func unspecifiedExtraSample(_ file:URL)->Bool {
        guard ["tif","tiff"].contains(file.pathExtension.lowercased()),
              let handle=try? FileHandle(forReadingFrom:file) else{return false}
        defer{try? handle.close()}
        guard let header=try? handle.read(upToCount:8),header.count==8 else{return false}
        let le=header.starts(with:[73,73,42,0])
        guard le || header.starts(with:[77,77,0,42]) else{return false}
        func value(_ data:Data,_ pos:Int,_ length:Int)->Int {
            (0..<length).reduce(0){$0 | (Int(data[pos+(le ? $1:length-1-$1)])<<($1*8))}
        }
        let offset=value(header,4,4)
        guard offset>=8,(try? handle.seek(toOffset:UInt64(offset))) != nil,
              let size=try? handle.read(upToCount:2),size.count==2 else{return false}
        let count=value(size,0,2)
        guard (1...4096).contains(count),let entries=try? handle.read(upToCount:12*count),
              entries.count==12*count else{return false}
        for i in stride(from:0,to:entries.count,by:12) where value(entries,i,2)==338 {
            return value(entries,i+2,2)==3 && value(entries,i+4,4)==1 && value(entries,i+8,2)==0
        }
        return false
    }
    private static func plateSource(_ file:URL,pixels:Int,skipExtra:Bool,forDisplay:Bool=false)->(CGImage,Int,Int)? {
        let options=[kCGImageSourceShouldCache:false] as CFDictionary
        guard ["psd","tif","tiff"].contains(file.pathExtension.lowercased()),
              let src=CGImageSourceCreateWithURL(file as CFURL,options),
              let meta=CGImageSourceCopyPropertiesAtIndex(src,0,options) as? [CFString:Any],
              meta[kCGImagePropertyColorModel] as? String == "CMYK",
              meta[kCGImagePropertyDepth] as? Int == 8,
              (meta[kCGImagePropertyOrientation] as? Int ?? 1)==1,
              let w=meta[kCGImagePropertyPixelWidth] as? Int,let h=meta[kCGImagePropertyPixelHeight] as? Int,
              (1...32000).contains(w),(1...32000).contains(h),w*h<=80_000_000,
              var image=CGImageSourceCreateImageAtIndex(src,0,options),
              image.width==w,image.height==h,image.bitsPerComponent==8,
              let space=image.colorSpace,space.model == .cmyk else{return nil}
        if skipExtra {
            guard image.bitsPerPixel==40,image.alphaInfo == .last,let provider=image.dataProvider else{return nil}
            var profile=space
            if forDisplay,meta[kCGImagePropertyProfileName]==nil,
               let url=Bundle.main.url(forResource:"print",withExtension:"icc"),
               let bytes=try? Data(contentsOf:url),let generic=CGColorSpace(iccData:bytes as CFData),
               generic.model == .cmyk {profile=generic}
            // Reuse the unpremultiplied samples before downsampling. Replacing
            // alpha on an already converted thumbnail cannot restore lost ink.
            guard let opaque=CGImage(width:w,height:h,bitsPerComponent:8,bitsPerPixel:40,
                bytesPerRow:image.bytesPerRow,space:profile,
                bitmapInfo:CGBitmapInfo(rawValue:CGImageAlphaInfo.noneSkipLast.rawValue),
                provider:provider,decode:image.decode,shouldInterpolate:true,intent:image.renderingIntent) else{return nil}
            image=opaque
        }
        let limit=max(128,min(pixels,3200))
        let scale=min(1,Double(limit)/Double(max(w,h)))
        let width=max(1,Int((Double(w)*scale).rounded()))
        let height=max(1,Int((Double(h)*scale).rounded()))
        return (image,width,height)
    }
    // Preserve the source inks for overprint. ImageIO's thumbnail path converts
    // CMYK to RGB before resampling, losing the distinction between K and CMY.
    // The response starts with two little-endian UInt32s, then interleaved CMYK8.
    func inkData(_ name:String,pixels:Int) -> Data? {
        guard let file=validatedLink(name),
              let (image,width,height)=Self.plateSource(file,pixels:pixels,skipExtra:Self.unspecifiedExtraSample(file)),
              let space=image.colorSpace else{return nil}
        var result=Data(count:8+width*height*4)
        let success=result.withUnsafeMutableBytes { (bytes:UnsafeMutableRawBufferPointer) -> Bool in
            bytes.storeBytes(of:UInt32(width).littleEndian,as:UInt32.self)
            bytes.storeBytes(of:UInt32(height).littleEndian,toByteOffset:4,as:UInt32.self)
            guard let start=bytes.baseAddress,
                  let ctx=CGContext(data:start.advanced(by:8),width:width,height:height,
                      bitsPerComponent:8,bytesPerRow:width*4,space:space,
                      bitmapInfo:CGImageAlphaInfo.none.rawValue) else{return false}
            ctx.interpolationQuality = .high
            ctx.draw(image,in:CGRect(x:0,y:0,width:width,height:height))
            return true
        }
        return success ? result:nil
    }
}
