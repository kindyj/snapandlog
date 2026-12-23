import AVFoundation
import CoreImage
import ImageIO
import UniformTypeIdentifiers

// frames <recording> <folder for PNGs>: one line for each frame of a screen recording.
let input = URL(fileURLWithPath: CommandLine.arguments[1])
let folder = URL(fileURLWithPath: CommandLine.arguments[2])
try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
let asset = AVURLAsset(url: input)
let track = try await asset.loadTracks(withMediaType: .video)[0]
let reader = try AVAssetReader(asset: asset)
let output = AVAssetReaderTrackOutput(track: track, outputSettings: [
    kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
])
reader.add(output)
reader.startReading()
let context = CIContext()
let columns = 24, rows = 48
var index = 0
var first: Double?
var before: [Int] = []
while let sample = output.copyNextSampleBuffer() {
    guard let buffer = CMSampleBufferGetImageBuffer(sample) else { continue }
    let time = CMSampleBufferGetPresentationTimeStamp(sample).seconds
    if first == nil { first = time }
    CVPixelBufferLockBaseAddress(buffer, .readOnly)
    let width = CVPixelBufferGetWidth(buffer), height = CVPixelBufferGetHeight(buffer)
    let stride = CVPixelBufferGetBytesPerRow(buffer)
    let bytes = CVPixelBufferGetBaseAddress(buffer)!.assumingMemoryBound(to: UInt8.self)
    var grid: [Int] = []
    var white = 0, dark = 0, sum = 0
    var counts: [String: Int] = [:]
    for r in 0..<rows {
        for c in 0..<columns {
            let x = (c * 2 + 1) * width / (columns * 2), y = (r * 2 + 1) * height / (rows * 2)
            let p = bytes + y * stride + x * 4
            let (b, g, red) = (Int(p[0]), Int(p[1]), Int(p[2]))
            grid += [red, g, b]
            sum += (red + g + b) / 3
            if min(red, g, b) >= 236 { white += 1 }
            if max(red, g, b) <= 34 { dark += 1 }
            counts[String(format: "#%02x%02x%02x", red & 0xFC, g & 0xFC, b & 0xFC), default: 0] += 1
        }
    }
    CVPixelBufferUnlockBaseAddress(buffer, .readOnly)
    let cells = rows * columns
    let top = counts.max { $0.value < $1.value }!
    let changed = before.isEmpty ? 0 : zip(grid, before).reduce(0) { $0 + abs($1.0 - $1.1) } / grid.count
    before = grid
    let ms = Int(((time - first!) * 1000).rounded())
    print(String(format: "%4d %6d ms  mean %3d  light %3d%%  dark %3d%%  most %@ %3d%%  change %d",
                 index, ms, sum / cells, white * 100 / cells, dark * 100 / cells, top.key, top.value * 100 / cells, changed))
    let scale = 240 / CGFloat(width)
    let image = CIImage(cvPixelBuffer: buffer).transformed(by: CGAffineTransform(scaleX: scale, y: scale))
    let name = String(format: "%04d-%05dms.png", index, ms)
    if let cg = context.createCGImage(image, from: image.extent),
       let out = CGImageDestinationCreateWithURL(folder.appendingPathComponent(name) as CFURL, UTType.png.identifier as CFString, 1, nil) {
        CGImageDestinationAddImage(out, cg, nil)
        CGImageDestinationFinalize(out)
    }
    index += 1
}
print("frames \(index), reader status \(reader.status.rawValue)")
