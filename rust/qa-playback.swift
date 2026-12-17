// Exercise Apple's playback stack independently of FFmpeg and the muxer.
// The end-of-file seek can fall within a long final sample in a hidden WebView.
import AVFoundation
import CoreGraphics
import Foundation

@main
struct Playback {
    static func main() async throws {
        let asset = AVURLAsset(url: URL(fileURLWithPath: CommandLine.arguments[1]))
        let duration = try await asset.load(.duration).seconds
        let playable = try await asset.load(.isPlayable)
        let tracks = try await asset.load(.tracks)
        guard duration.isFinite, duration > 1, playable, tracks.count == 1,
              tracks[0].mediaType == .video else { throw Failure.unsupported }
        let reader = AVAssetImageGenerator(asset: asset)
        reader.requestedTimeToleranceAfter = .zero
        reader.requestedTimeToleranceBefore = .zero
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        for (time, channel) in [(duration - 0.25, 1), (0.0, 2), (duration - 0.05, 1)] {
            let image = try await reader.image(at: CMTime(seconds: time, preferredTimescale: 1000)).image
            guard let ctx = CGContext(data:nil, width:1, height:1, bitsPerComponent:8, bytesPerRow:4,
                space:colorSpace, bitmapInfo:CGImageAlphaInfo.premultipliedLast.rawValue) else { throw Failure.unsupported }
            ctx.draw(image, in: CGRect(x:0,y:0,width:1,height:1))
            guard let rgb = ctx.data?.assumingMemoryBound(to: UInt8.self),
                  rgb[channel] > 190, rgb[0] < 40 else { throw Failure.wrongTime }
        }
        print("AVFoundation decoded three random seeks including the last 50 ms")
    }
    enum Failure: Error { case unsupported, wrongTime }
}
