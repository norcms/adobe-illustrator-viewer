import Foundation
import CoreGraphics

// Sample a generic four-channel print profile once at build time.
// Runtime vector color conversion uses the compact table without external files.
let profile=try Data(contentsOf:URL(fileURLWithPath:"Mac/vendor/print.icc"))
let cmyk=CGColorSpace(iccData:profile as CFData)!
let srgb=CGColorSpace(name:CGColorSpace.sRGB)!
var data=Data()
for c in 0...16 {
    for m in 0...16 {
        for y in 0...16 {
            for k in 0...16 {
                let input:[CGFloat]=[CGFloat(c)/16,CGFloat(m)/16,CGFloat(y)/16,CGFloat(k)/16,1]
                let color=CGColor(colorSpace:cmyk,components:input)!.converted(to:srgb,intent:.relativeColorimetric,options:nil)!
                for component in color.components!.prefix(3) {
                    data.append(UInt8(clamping:Int(round(component*255))))
                }
            }
        }
    }
}
try data.write(to:URL(fileURLWithPath:"work/mac/print.rgb"))
