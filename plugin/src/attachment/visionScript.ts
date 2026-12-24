// Mac 本机识别文字用的 Swift 脚本，原样存成字符串（插件和 .lifesystem/cli.mjs 都内嵌；不用打包器另配加载器）。
// 改了脚本，vision.ts 按内容哈希自动重编。
export default String.raw`// 内嵌于插件和 .lifesystem/cli.mjs。图片输出识别文字；--pdf <页数上限> <路径> 输出按原页序排列的 JSON。
import Foundation
import Vision
import AppKit
import PDFKit

func observations(_ image: CGImage) throws -> [VNRecognizedTextObservation] {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.recognitionLanguages = ["zh-Hans", "zh-Hant", "en-US"]
    request.usesLanguageCorrection = true
    try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
    return request.results ?? []
}

func lineText(_ o: VNRecognizedTextObservation) -> String? { o.topCandidates(1).first?.string }

// 长截图整张交给 Vision 会被缩小到认不出字：高超过宽 3 倍的切成高约 2 倍宽的段，段与段上下多切一截，
// 每行只算在它中心所在的那一段，跨在切口上的行不会断开也不会重复。
func recognize(_ image: CGImage) throws -> String {
    let w = image.width, h = image.height
    let strip = max(w * 2, 1200)
    if h <= strip * 3 / 2 { return try observations(image).compactMap(lineText).joined(separator: "\n") }
    let margin = max(w / 5, 160)
    var lines: [String] = []
    var top = 0
    while top < h {
        let bottom = min(h, top + strip)
        let y0 = max(0, top - margin), y1 = min(h, bottom + margin)
        guard let crop = image.cropping(to: CGRect(x: 0, y: y0, width: w, height: y1 - y0)) else { break }
        let ch = Double(y1 - y0)
        for o in try observations(crop) {
            let center = Double(y0) + (1 - Double(o.boundingBox.midY)) * ch
            if center >= Double(top) && center < Double(bottom), let s = lineText(o) { lines.append(s) }
        }
        top = bottom
    }
    return lines.joined(separator: "\n")
}

struct PageText: Encodable {
    let text: String
    var partial = false
    var truncated = false
}

func readPage(_ page: PDFPage?, index: Int, limit: Int) -> PageText {
    guard let page = page else { return PageText(text: "", partial: true) }
    let layer = page.string ?? ""
    if layer.filter({ !$0.isWhitespace }).utf16.count >= 20 { return PageText(text: layer) }
    guard index < limit else { return PageText(text: layer, truncated: true) }
    let box = page.bounds(for: .cropBox)
    let size = NSSize(width: box.width * 150 / 72, height: box.height * 150 / 72)
    guard size.width > 0, size.height > 0,
          let image = page.thumbnail(of: size, for: .cropBox).cgImage(forProposedRect: nil, context: nil, hints: nil),
          let text = try? recognize(image) else { return PageText(text: layer, partial: true) }
    return PageText(text: text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? layer : text)
}

let args = Array(CommandLine.arguments.dropFirst())
if args.count == 3 && args[0] == "--pdf" {
    guard let limit = Int(args[1]), let doc = PDFDocument(url: URL(fileURLWithPath: args[2])), !doc.isLocked else { exit(1) }
    let pages = (0..<doc.pageCount).map { i in autoreleasepool { readPage(doc.page(at: i), index: i, limit: limit) } }
    FileHandle.standardOutput.write(try JSONEncoder().encode(pages))
} else {
    guard args.count == 1, let image = NSImage(contentsOfFile: args[0])?.cgImage(forProposedRect: nil, context: nil, hints: nil) else { exit(1) }
    print(try recognize(image))
}
`;
