// Reads every picture of the page whole, frame by frame, as a Mac shows it. scripts/check-readme.py only looks at how
// each file begins.
import Foundation
import ImageIO

let root = URL(fileURLWithPath: FileManager.default.currentDirectoryPath), media = root.appendingPathComponent(".github/media")

/// How many frames it has, all of them good; none if any is broken.
func frames(_ file: URL) -> Int? {
    guard let source = CGImageSourceCreateWithURL(file as CFURL, nil), CGImageSourceGetStatus(source) == .statusComplete else { return nil }
    let count = CGImageSourceGetCount(source), whole = [kCGImageSourceShouldCacheImmediately: true] as CFDictionary
    for index in 0..<count where CGImageSourceCreateImageAtIndex(source, index, whole) == nil || CGImageSourceGetStatusAtIndex(source, index) != .statusComplete {
        return nil
    }
    return count > 0 ? count : nil
}

let pictures = try FileManager.default.contentsOfDirectory(at: media, includingPropertiesForKeys: nil).sorted { $0.path < $1.path }
var broken = pictures.isEmpty ? ["\(media.path): no pictures"] : []
for file in pictures + [root.appendingPathComponent(".github/social.png")] {
    let name = file.lastPathComponent, count = frames(file)
    // The coast of the cover and the scene of Faro on Screen move.
    if count == nil || (count == 1) == (name.hasPrefix("faro-") || name.hasPrefix("screen-")) { broken.append("\(name): \(count.map { "\($0) frame(s)" } ?? "cannot be read whole")") }
    else { print("\(name) · \(count!)") }
}
if !broken.isEmpty {
    FileHandle.standardError.write(Data((broken.joined(separator: "\n") + "\n").utf8))
    exit(1)
}
