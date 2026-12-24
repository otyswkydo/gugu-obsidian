import AVFoundation
import AppKit

// usage: swift frames.swift <video> <outdir> <count>
let args = CommandLine.arguments
let url = URL(fileURLWithPath: args[1])
let outDir = args[2]
let count = Int(args[3]) ?? 8
let asset = AVURLAsset(url: url)
let dur = CMTimeGetSeconds(asset.duration)
print("duration_seconds=\(dur)")
let gen = AVAssetImageGenerator(asset: asset)
gen.appliesPreferredTrackTransform = true
gen.maximumSize = CGSize(width: 640, height: 640)
for i in 0..<count {
    let t = dur * (Double(i) + 0.5) / Double(count)
    do {
        let cg = try gen.copyCGImage(at: CMTime(seconds: t, preferredTimescale: 600), actualTime: nil)
        let rep = NSBitmapImageRep(cgImage: cg)
        let data = rep.representation(using: .jpeg, properties: [.compressionFactor: 0.6])!
        let p = "\(outDir)/f\(String(format: "%02d", i))_\(Int(t))s.jpg"
        try data.write(to: URL(fileURLWithPath: p))
        print(p)
    } catch { print("fail at \(t): \(error)") }
}
