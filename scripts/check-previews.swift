// Decode the actual README assets on macOS. The portable link check only reads file headers.
import AVFoundation
import Foundation
import ImageIO

struct PreviewError: Error, CustomStringConvertible {
    let description: String

    init(_ url: URL, _ reason: String) {
        description = "\(url.lastPathComponent): \(reason)"
    }
}

func checkImage(_ url: URL, animated: Bool = false) throws {
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
          CGImageSourceGetStatus(source) == .statusComplete else {
        throw PreviewError(url, "incomplete image")
    }
    let count = CGImageSourceGetCount(source)
    guard count > (animated ? 1 : 0) else { throw PreviewError(url, "missing frames") }
    let options = [kCGImageSourceShouldCacheImmediately: true] as CFDictionary
    for index in 0..<count {
        guard let frame = CGImageSourceCreateImageAtIndex(source, index, options),
              frame.width > 0, frame.height > 0,
              CGImageSourceGetStatusAtIndex(source, index) == .statusComplete else {
            throw PreviewError(url, "unreadable frame \(index)")
        }
    }
    print("\(url.lastPathComponent) · \(count) decoded frame(s)")
}

func checkFilm(_ url: URL, seconds: Int) async throws {
    let asset = AVURLAsset(url: url)
    let duration = try await asset.load(.duration).seconds
    let video = try await asset.loadTracks(withMediaType: .video)
    let audio = try await asset.loadTracks(withMediaType: .audio)
    guard video.count == 1, audio.count == 1, abs(duration - Double(seconds)) < 0.5 else {
        throw PreviewError(url, "expected a \(seconds)-second film with video and sound")
    }

    let reader = try AVAssetReader(asset: asset)
    let frames = AVAssetReaderTrackOutput(track: video[0], outputSettings: [
        kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
    ])
    let sound = AVAssetReaderTrackOutput(track: audio[0], outputSettings: [
        AVFormatIDKey: kAudioFormatLinearPCM, AVLinearPCMBitDepthKey: 16,
        AVLinearPCMIsFloatKey: false, AVLinearPCMIsNonInterleaved: false
    ])
    guard reader.canAdd(frames), reader.canAdd(sound) else {
        throw PreviewError(url, "unsupported media track")
    }
    var lastFrame = -1.0, audioEnd = 0.0
    var count = 0, audible = 0, samples = 0
    func checkFrame(_ buffer: CMSampleBuffer) throws {
        let time = buffer.presentationTimeStamp.seconds
        guard buffer.imageBuffer != nil, time > lastFrame, time - max(0, lastFrame) < 0.25 else {
            throw PreviewError(url, "missing or out-of-order frame at \(time)s")
        }
        lastFrame = time
        count += 1
    }
    func checkSound(_ buffer: CMSampleBuffer) throws {
        guard let block = buffer.dataBuffer else { throw PreviewError(url, "missing sound") }
        let length = CMBlockBufferGetDataLength(block)
        guard length > 0, length.isMultiple(of: 2) else { throw PreviewError(url, "invalid PCM data") }
        var pcm = [Int16](repeating: 0, count: length / 2)
        let result = pcm.withUnsafeMutableBytes {
            CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: length, destination: $0.baseAddress!)
        }
        guard result == kCMBlockBufferNoErr else { throw PreviewError(url, "unreadable audio") }
        samples += pcm.count
        for sample in pcm where abs(Int(sample)) > 10 { audible += 1 }
        audioEnd = buffer.presentationTimeStamp.seconds + buffer.duration.seconds
    }
    if #available(macOS 26, *) {
        let videoReader = reader.outputProvider(for: frames)
        let audioReader = reader.outputProvider(for: sound)
        try reader.start()
        while let sample = try await videoReader.next() {
            try sample.withUnsafeSampleBuffer { try checkFrame($0) }
        }
        while let sample = try await audioReader.next() {
            try sample.withUnsafeSampleBuffer { try checkSound($0) }
        }
    } else {
        // Xcode 26 also runs on macOS 15.6.
        reader.add(frames)
        reader.add(sound)
        guard reader.startReading() else { throw PreviewError(url, "cannot start decoder") }
        while let buffer = frames.copyNextSampleBuffer() { try checkFrame(buffer) }
        while let buffer = sound.copyNextSampleBuffer() { try checkSound(buffer) }
    }
    guard reader.status == .completed, abs(duration - lastFrame) < 0.25,
          abs(duration - audioEnd) < 0.25, audible > samples / 10 else {
        throw PreviewError(url, "incomplete playback or silent audio")
    }
    print("\(url.lastPathComponent) · \(count) decoded frames · \(duration)s with audio")
}

let root = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
let preview = root.appendingPathComponent(".github/media/preview")
do {
    try checkImage(root.appendingPathComponent(".github/social.png"))
    try checkImage(preview.appendingPathComponent("faro.gif"), animated: true)
    for (language, file) in [("en", "README.md"), ("es", "README.es.md")] {
        let url = root.appendingPathComponent(file)
        let text = try String(contentsOf: url, encoding: .utf8)
        let image = "devices-\(language).png"
        let film = "faro-\(language).mp4"
        let link = "href=\".github/media/preview/\(film)?raw=1\""
        guard text.contains(".github/media/preview/\(image)"),
              let range = text.range(of: link),
              let label = text[range.upperBound...].split(separator: "<").first,
              let seconds = label.firstMatch(of: /([0-9]+)\s*s\b/).flatMap({ Int($0.1) }) else {
            throw PreviewError(url, "missing localised image, film or duration")
        }
        try checkImage(preview.appendingPathComponent(image))
        try await checkFilm(preview.appendingPathComponent(film), seconds: seconds)
    }
} catch {
    FileHandle.standardError.write(Data("README preview check failed: \(error)\n".utf8))
    exit(1)
}
