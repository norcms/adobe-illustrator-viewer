import Foundation
import ImageIO
import CoreGraphics

// Photoshop EPS files often contain a JPEG image stream after %%BeginBinary.
// Only read the raster bytes. Never send file content to a PostScript interpreter.
enum EmbeddedEPS {
    static func ascii85(_ bytes:Data.SubSequence) -> Data? {
        var result=Data()
        result.reserveCapacity(min(bytes.count,32*1024*1024))
        var n=0, x:UInt64=0, ending=false
        for byte in bytes {
            if byte<=32{continue}
            if ending {
                guard byte==62,n != 1 else{return nil}
                if n>1 {
                    for _ in n..<5{x=x*85+84}
                    guard x<=UInt32.max else{return nil}
                    for i in 0..<(n-1){result.append(UInt8(truncatingIfNeeded:x>>(24-i*8)))}
                }
                return result
            }
            if byte==126{ending=true;continue}
            if byte==122 && n==0 {result.append(contentsOf:[0,0,0,0]);continue}
            guard byte>=33,byte<=117,result.count<96*1024*1024 else{return nil}
            x=x*85+UInt64(byte-33);n+=1
            if n==5 {
                guard x<=UInt32.max else{return nil}
                result.append(UInt8(truncatingIfNeeded:x>>24))
                result.append(UInt8(truncatingIfNeeded:x>>16))
                result.append(UInt8(truncatingIfNeeded:x>>8))
                result.append(UInt8(truncatingIfNeeded:x))
                n=0;x=0
            }
        }
        return nil
    }
    private static func jpeg(_ data:Data,pixels:Int)->CGImage? {
        guard let marker=data.range(of:Data("%%BeginBinary:".utf8)),
              let begin=data.range(of:Data("beginimage".utf8),in:marker.upperBound..<min(marker.upperBound+160,data.count)) else{return nil}
        let config=data[max(0,marker.lowerBound-800)..<marker.lowerBound]
        guard config.range(of:Data("/ASCII85Decode".utf8)) != nil, config.range(of:Data("/DCTDecode".utf8)) != nil,
              let jpg=ascii85(data[begin.upperBound...]),jpg.starts(with:[255,216,255]),
              let src=CGImageSourceCreateWithData(jpg as CFData,nil),
              let meta=CGImageSourceCopyPropertiesAtIndex(src,0,nil) as? [CFString:Any],
              let w=meta[kCGImagePropertyPixelWidth] as? Int,let h=meta[kCGImagePropertyPixelHeight] as? Int,
              w>0,h>0,w<40000,h<40000,w*h<=64_000_000,
              var image=CGImageSourceCreateImageAtIndex(src,0,nil) else{return nil}
        // The EPS Decode array is authoritative. ImageIO assumes inverted CMYK
        // for Adobe APP14 JPEGs, which can turn an otherwise correct photo black.
        if image.colorSpace?.model == .cmyk,let cs=image.colorSpace,let provider=image.dataProvider,
           config.range(of:Data("/Decode [0 1 0 1 0 1 0 1]".utf8)) != nil,
           let normal=CGImage(width:w,height:h,bitsPerComponent:image.bitsPerComponent,bitsPerPixel:image.bitsPerPixel,bytesPerRow:image.bytesPerRow,space:cs,bitmapInfo:image.bitmapInfo,provider:provider,decode:nil,shouldInterpolate:true,intent:.defaultIntent){
            image=normal
        }
        let scale=min(1.0,Double(pixels)/Double(max(w,h)))
        let width=max(1,Int(Double(w)*scale)),height=max(1,Int(Double(h)*scale))
        guard let ctx=CGContext(data:nil,width:width,height:height,bitsPerComponent:8,bytesPerRow:0,space:CGColorSpaceCreateDeviceRGB(),bitmapInfo:CGImageAlphaInfo.noneSkipLast.rawValue) else{return nil}
        ctx.interpolationQuality = .high
        ctx.draw(image,in:CGRect(x:0,y:0,width:width,height:height))
        return ctx.makeImage()
    }
    static func image(file:URL,pixels:Int) -> CGImage? {
        guard let bytes=try? Data(contentsOf:file,options:.mappedIfSafe),bytes.count>30,bytes.count<160*1024*1024 else{return nil}
        if let picture=jpeg(bytes,pixels:pixels){return picture}
        guard bytes.starts(with:[0xc5,0xd0,0xd3,0xc6]) else{return nil}
        func le32(_ k:Int)->Int {
            (0..<4).reduce(0){$0 | (Int(bytes[k+$1])<<($1*8))}
        }
        let offset=le32(20), size=le32(24)
        guard offset>=30,size>0,offset+size<=bytes.count else{return nil}
        let tiff=bytes.subdata(in:offset..<(offset+size))
        guard tiff.starts(with:[73,73,42,0]) || tiff.starts(with:[77,77,0,42]),
              let source=CGImageSourceCreateWithData(tiff as CFData,nil) else{return nil}
        return CGImageSourceCreateThumbnailAtIndex(source,0,[kCGImageSourceCreateThumbnailFromImageAlways:true,kCGImageSourceThumbnailMaxPixelSize:pixels] as CFDictionary)
    }
}
