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
func render(_ m: Model, to output: URL, fontURL: URL?) throws -> Int {
    guard (1...4).contains(m.scale), m.width == 589, m.columns == [45,35,250,170,89],
          m.titleHeight == 36, m.headerHeight == 23, m.rowHeight == 29,
          m.headers.count == 5, m.rows.count <= 5000 else { throw RenderError.invalidInput }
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
    // Measure wrapped display names with the same font used to draw them.
    // Core Text breaks at word boundaries when possible, including cluster
    // boundaries for long unbroken names.
    struct NameLine {
        let line: CTLine
        let ascent: CGFloat
        let descent: CGFloat
        var height: CGFloat { ceil(ascent + descent) }
    }
    let nameAttrs: [NSAttributedString.Key: Any] = [
        NSAttributedString.Key(kCTFontAttributeName as String): nameFont,
        NSAttributedString.Key(kCTForegroundColorAttributeName as String): color("#000000")
    ]
    func nameLines(_ value: String) throws -> [NameLine] {
        let clean = value.replacingOccurrences(of: "\r", with: " ").replacingOccurrences(of: "\n", with: " ")
        let attributed = NSAttributedString(string: clean, attributes: nameAttrs)
        let typesetter = CTTypesetterCreateWithAttributedString(attributed)
        let available = Double(m.columns[2] - 6)
        var lines: [NameLine] = []
        var offset = 0
        while offset < attributed.length {
            var count = CTTypesetterSuggestLineBreak(typesetter, offset, available)
            if count == 0 { count = CTTypesetterSuggestClusterBreak(typesetter, offset, available) }
            guard count > 0 else { throw RenderError.invalidInput }
            let line = CTTypesetterCreateLine(typesetter, CFRange(location: offset, length: count))
            var ascent: CGFloat = 0, descent: CGFloat = 0
            _ = CTLineGetTypographicBounds(line, &ascent, &descent, nil)
            lines.append(NameLine(line: line, ascent: ascent, descent: descent))
            offset += count
        }
        return lines
    }
    let names = try m.rows.map { try nameLines($0.name) }
    let rowHeights = names.map { lines in
        max(m.rowHeight, Int(lines.reduce(CGFloat(0)) { $0 + $1.height }) + 4)
    }
    let h = m.titleHeight + m.headerHeight + rowHeights.reduce(0, +)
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
    func drawName(_ lines: [NameLine], _ r: CGRect) {
        let cell = r.insetBy(dx: 3, dy: 2)
        let total = lines.reduce(CGFloat(0)) { $0 + $1.height }
        var top = cell.midY + total / 2
        ctx.saveGState()
        ctx.clip(to: cell)
        for line in lines {
            ctx.textPosition = CGPoint(x: cell.minX,
                                       y: top - line.height / 2 - (line.ascent - line.descent) / 2)
            CTLineDraw(line.line, ctx)
            top -= line.height
        }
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
    var y = m.titleHeight + m.headerHeight
    for (i,row) in m.rows.enumerated() {
        let rowHeight = rowHeights[i]
        func cell(_ col: Int) -> CGRect { rect(xs[col],y,m.columns[col],rowHeight) }
        fill(rect(0,y,m.width,rowHeight),color(row.background))
        text(row.rank,row.medal ? emoji : rankFont,black,cell(0),center:true)
        let avatarCell = cell(1)
        avatar(row.avatar,CGRect(x: avatarCell.minX, y: avatarCell.midY - 14.5, width: 29, height: 29))
        drawName(names[i],cell(2))
        text(row.username,idFont,black,cell(3))
        text(row.result,resultFont,color(row.resultColor),cell(4),center:true)
        y += rowHeight
    }
    guard let image = ctx.makeImage(),
          let dest = CGImageDestinationCreateWithURL(output as CFURL,"public.png" as CFString,1,nil) else { throw RenderError.png }
    CGImageDestinationAddImage(dest,image,nil)
    guard CGImageDestinationFinalize(dest) else { throw RenderError.png }
    return h
}
do {
    let args = CommandLine.arguments
    guard args.count == 3 || args.count == 4 else { throw RenderError.invalidInput }
    let model = try JSONDecoder().decode(Model.self, from: Data(contentsOf: URL(fileURLWithPath: args[1])))
    print(try render(model, to: URL(fileURLWithPath: args[2]), fontURL: args.count == 4 ? URL(fileURLWithPath: args[3]) : nil))
} catch {
    FileHandle.standardError.write(Data("Native renderer failed: \(error)\n".utf8))
    exit(1)
}
