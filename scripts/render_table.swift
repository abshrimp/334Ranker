import AppKit
import CoreText
import ImageIO
import Foundation

struct Row: Decodable {
    let rank: String
    let medal: Bool
    let name: String
    let username: String
    let result: String
    let background: String
    let resultColor: String
    let avatar: String?
}
struct Model: Decodable {
    let title: String
    let scale: Int
    let width: Int
    let titleHeight: Int
    let headerHeight: Int
    let rowHeight: Int
    let columns: [Int]
    let headers: [String]
    let rows: [Row]
}
enum RenderError: Error { case invalidInput, invalidFont, missingEmoji, bitmap, png }
func color(_ hex: String) -> CGColor {
    let n = UInt32(hex.dropFirst(), radix: 16) ?? 0
    return CGColor(red: CGFloat((n >> 16) & 255) / 255, green: CGFloat((n >> 8) & 255) / 255,
                   blue: CGFloat(n & 255) / 255, alpha: 1)
}
func font(_ names: [String], _ size: CGFloat, bold: Bool = true) -> CTFont {
    for name in names {
        if let f = NSFont(name: name, size: size) {
            return CTFontCreateWithName(f.fontName as CFString, size, nil)
        }
    }
    let fallback = bold ? NSFont.boldSystemFont(ofSize: size) : NSFont.systemFont(ofSize: size)
    return CTFontCreateWithName(fallback.fontName as CFString, size, nil)
}
func render(_ m: Model, to output: URL, fontURL: URL?) throws {
    guard (1...4).contains(m.scale), m.width == 589, m.columns == [45,35,250,170,89],
          m.titleHeight == 36, m.headerHeight == 23, m.rowHeight == 29,
          m.headers.count == 5, m.rows.count <= 5000 else { throw RenderError.invalidInput }
    let h = m.titleHeight + m.headerHeight + m.rowHeight * m.rows.count
    let width = m.width * m.scale, height = h * m.scale
    // Bound memory before allocating the bitmap; do not silently drop tied ranks.
    guard width * height <= 64_000_000,
          let ctx = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
                              bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                              bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { throw RenderError.bitmap }
    ctx.scaleBy(x: CGFloat(m.scale), y: CGFloat(m.scale))
    ctx.textMatrix = .identity
    ctx.interpolationQuality = .high
    let black = color("#000000"), white = color("#ffffff")
    func rect(_ x: Int, _ y: Int, _ w: Int, _ ht: Int) -> CGRect {
        CGRect(x: CGFloat(x), y: CGFloat(h-y-ht), width: CGFloat(w), height: CGFloat(ht))
    }
    func fill(_ r: CGRect, _ c: CGColor) { ctx.setFillColor(c); ctx.fill(r) }
    let emoji = CTFontCreateWithName("AppleColorEmoji" as CFString, 16, nil)
    guard CTFontCopyPostScriptName(emoji) as String == "AppleColorEmoji" else { throw RenderError.missingEmoji }
    var nameFonts = ["NotoSansJP-Bold", "NotoSansCJKjp-Bold", "NotoSans-Bold", "HiraginoSans-W6"]
    if let url = fontURL {
        guard let descriptors = CTFontManagerCreateFontDescriptorsFromURL(url as CFURL) as? [CTFontDescriptor],
              let desc = descriptors.first(where: {
                  (CTFontDescriptorCopyAttribute($0, kCTFontNameAttribute) as? String)?.localizedCaseInsensitiveContains("bold") == true
              }) ?? descriptors.first else { throw RenderError.invalidFont }
        _ = CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
        let registered = CTFontCreateWithFontDescriptor(desc, 13.333, nil)
        nameFonts.insert(CTFontCopyPostScriptName(registered) as String, at: 0)
    }
    let titleFont = font(["Arial-BoldMT"], 56.0/3)
    let headerFont = font(["ArialMT"], 40.0/3, bold: false)
    let rankFont = font(["Arial-BoldMT"], 16)
    let nameFont = font(nameFonts, 40.0/3)
    let idFont = font(nameFonts, 12)
    let resultFont = font(["NotoSans-Bold", "Arial-BoldMT"], 44.0/3)
    func text(_ value: String, _ f: CTFont, _ c: CGColor, _ r: CGRect, center: Bool = false) {
        let cell = r.insetBy(dx: 3, dy: 2)
        let clean = value.replacingOccurrences(of: "\r", with: " ").replacingOccurrences(of: "\n", with: " ")
        let attrs: [NSAttributedString.Key: Any] = [
            NSAttributedString.Key(kCTFontAttributeName as String): f,
            NSAttributedString.Key(kCTForegroundColorAttributeName as String): c
        ]
        let raw = CTLineCreateWithAttributedString(NSAttributedString(string: clean, attributes: attrs))
        let token = CTLineCreateWithAttributedString(NSAttributedString(string: "…", attributes: attrs))
        let line = CTLineCreateTruncatedLine(raw, Double(cell.width), .end, token) ?? raw
        var ascent: CGFloat = 0, descent: CGFloat = 0
        let w = CGFloat(CTLineGetTypographicBounds(line, &ascent, &descent, nil))
        ctx.saveGState()
        ctx.clip(to: cell)
        ctx.textPosition = CGPoint(x: center ? cell.midX-w/2 : cell.minX,
                                   y: cell.midY-(ascent-descent)/2)
        CTLineDraw(line, ctx)
        ctx.restoreGState()
    }
    func avatar(_ encoded: String?, _ cell: CGRect) {
        guard let encoded, let bytes = Data(base64Encoded: encoded),
              let src = CGImageSourceCreateWithData(bytes as CFData, nil),
              let image = CGImageSourceCreateThumbnailAtIndex(src, 0, [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: 29*m.scale
              ] as CFDictionary) else { return }
        let factor = min(cell.width/CGFloat(image.width), cell.height/CGFloat(image.height))
        ctx.draw(image, in: CGRect(x: cell.minX, y: cell.minY,
                                   width: CGFloat(image.width)*factor, height: CGFloat(image.height)*factor))
    }
    var xs = [0]
    for column in m.columns { xs.append(xs.last! + column) }
    fill(rect(0,0,m.width,h), white)
    let title = rect(0,0,m.width,m.titleHeight)
    fill(title, black); text(m.title,titleFont,white,title,center:true)
    for i in 0..<5 {
        text(m.headers[i],headerFont,black,rect(xs[i],m.titleHeight,m.columns[i],m.headerHeight),center:true)
    }
    fill(rect(0,m.titleHeight+m.headerHeight-1,m.width,1),black)
    for (i,row) in m.rows.enumerated() {
        let y = m.titleHeight + m.headerHeight + i*m.rowHeight
        func cell(_ col: Int) -> CGRect { rect(xs[col],y,m.columns[col],m.rowHeight) }
        fill(rect(0,y,m.width,m.rowHeight),color(row.background))
        text(row.rank,row.medal ? emoji : rankFont,black,cell(0),center:true)
        avatar(row.avatar,rect(xs[1],y,29,29))
        text(row.name,nameFont,black,cell(2))
        text(row.username,idFont,black,cell(3))
        text(row.result,resultFont,color(row.resultColor),cell(4),center:true)
    }
    guard let image = ctx.makeImage(),
          let dest = CGImageDestinationCreateWithURL(output as CFURL,"public.png" as CFString,1,nil) else { throw RenderError.png }
    CGImageDestinationAddImage(dest,image,nil)
    guard CGImageDestinationFinalize(dest) else { throw RenderError.png }
}
do {
    let args = CommandLine.arguments
    guard args.count == 3 || args.count == 4 else { throw RenderError.invalidInput }
    let model = try JSONDecoder().decode(Model.self, from: Data(contentsOf: URL(fileURLWithPath: args[1])))
    try render(model, to: URL(fileURLWithPath: args[2]), fontURL: args.count == 4 ? URL(fileURLWithPath: args[3]) : nil)
} catch {
    FileHandle.standardError.write(Data("Native renderer failed: \(error)\n".utf8))
    exit(1)
}
