import Foundation
import CoreGraphics
import VideoToolbox
import Vision

/// The video pipe is a dedicated child of the desktop panel. It has no default display.
public struct CompanionDisplay: Sendable {
    public let display: UInt32
    public let parent: Int32
    public let ocr: Bool
    public var fps: Int { ocr ? 1 : 2 }

    public init?(_ argv: [String], parentPID: Int32) {
        guard argv.count == 3 || (argv.count == 4 && argv[3] == "ocr"),
              argv[0] == "companion-video",
              argv[1...2].allSatisfy({ !$0.isEmpty && $0.utf8.allSatisfy { (48...57).contains($0) } }),
              let id = UInt32(argv[1]), id != 0,
              let pid = Int32(argv[2]), pid > 1, pid == parentPID else { return nil }
        display = id
        parent = pid
        ocr = argv.count == 4
    }

    public static func isDesktop(_ bundle: String?) -> Bool {
        guard let bundle = bundle?.lowercased() else { return false }
        return bundle == "com.faro.desktop" || bundle.hasPrefix("com.faro.desktop.") || bundle == "com.github.electron"
    }

    public func exclude(pid: Int32, ownPID: Int32, bundle: String, deny: DenyList, accessibility: Bool) -> Bool {
        pid == parent || pid == ownPID || Self.isDesktop(bundle) || deny.isDenied(bundle) ||
        ProtectedPanes.isSettings(bundle) || (!accessibility && WebPage.isBrowser(bundle))
    }

    public static func fit(width: Int, height: Int) -> (width: Int, height: Int)? {
        guard width > 0, height > 0 else { return nil }
        let ratio = min(1, 1344 / Double(width), 896 / Double(height))
        return (max(1, Int((Double(width) * ratio).rounded())), max(1, Int((Double(height) * ratio).rounded())))
    }

    /// Mirror shared/vault-hosts.ts and the browser-internal places protected in computer.ts.
    /// Neither a page address nor a window title is carried in the protocol.
    private static let vaults: Set<String> = [
        "pass.proton.me", "1password.com", "1password.eu", "1password.ca", "bitwarden.com", "bitwarden.eu",
        "lastpass.com", "lastpass.eu", "dashlane.com", "keepersecurity.com", "keepersecurity.eu",
        "keepersecurity.com.au", "keepersecurity.ca", "keepersecurity.jp", "keepersecurity.us", "nordpass.com",
        "passwords.google.com", "roboform.com", "enpass.io", "icloud.com", "icloud.com.cn", "vault.zoho.com",
        "vault.zoho.eu", "vault.zoho.in", "vault.zoho.com.au", "vault.zoho.jp", "vault.zohocloud.ca",
        "cloud.passbolt.com", "passwords.avira.com",
    ]

    public static func privatePage(_ place: String) -> Bool {
        let lower = place.lowercased()
        if lower == "about:logins" || lower.contains("-extension://") || lower.hasSuffix("://password-manager") { return true }
        guard let host = URLComponents(string: lower)?.host?.trimmingCharacters(in: CharacterSet(charactersIn: ".")) else { return false }
        return vaults.contains(host) || vaults.contains { host.hasSuffix("." + $0) }
    }

    /// In OCR mode the JPEG encoder is unreachable, even if recognition fails or finds no text.
    public func packet(_ image: CGImage, recognize: (CGImage) throws -> [String]) throws -> Data? {
        guard image.width <= 1344, image.height <= 896 else { return nil }
        var object: [String: Any] = ["width": image.width, "height": image.height]
        if ocr {
            var text = ""
            for row in try recognize(image) {
                let line = row.split(whereSeparator: \.isWhitespace).joined(separator: " ")
                if line.isEmpty { continue }
                if !text.isEmpty { text.append("\n") }
                for c in line {
                    if text.utf16.count + c.utf16.count > 3000 { break }
                    text.append(c)
                }
                if text.utf16.count >= 2999 { break }
            }
            object["text"] = text
        } else {
            guard let encoded = LiveFrameImage.encode(image), encoded.mime == "image/jpeg",
                  encoded.data.count < 2_000_000 else { return nil }
            object["jpeg"] = encoded.data.base64EncodedString()
        }
        var result = try JSONSerialization.data(withJSONObject: object, options: [.withoutEscapingSlashes])
        result.append(10)
        return result
    }
}

/// Only the encoder queue owns this state. Reuse the last verified packet on an idle screen.
/// The caller checks privacy again before each write, even if no new surface arrived.
public struct CompanionDisplayEncoder {
    private let request: CompanionDisplay
    private var packet: Data?
    private var lastTick: TimeInterval?

    public init(_ request: CompanionDisplay) { self.request = request }

    public enum Failure: Error { case unusableFrame }

    public mutating func tick(_ frames: LatestDisplayFrame<CVPixelBuffer>, at now: TimeInterval) throws -> Data? {
        if let lastTick, now - lastTick < 0.8 / Double(request.fps) { return nil }
        if let buffer = frames.take() {
            // An unusable replacement invalidates the old frame. Never replay it after a failure.
            packet = nil
            var image: CGImage?
            guard VTCreateCGImageFromCVPixelBuffer(buffer, options: nil, imageOut: &image) == noErr, let image,
                  let encoded = try request.packet(image, recognize: Self.recognize) else { throw Failure.unusableFrame }
            packet = encoded
        }
        if packet != nil { lastTick = now }
        return packet
    }

    private static func recognize(_ image: CGImage) throws -> [String] {
        let recognition = VNRecognizeTextRequest()
        recognition.recognitionLevel = .fast
        recognition.usesLanguageCorrection = false
        let available = try recognition.supportedRecognitionLanguages()
        let languages = ["es", "en"].compactMap { code in available.first { $0 == code || $0.hasPrefix(code + "-") } }
        if !languages.isEmpty { recognition.recognitionLanguages = languages }
        try VNImageRequestHandler(cgImage: image, options: [:]).perform([recognition])
        return (recognition.results ?? []).compactMap { $0.topCandidates(1).first?.string }
    }
}

/// One pending surface and one in use. An expensive OCR pass or a slow pipe never queues more work.
public final class LatestDisplayFrame<Frame>: @unchecked Sendable {
    private let lock = NSLock()
    private var frame: Frame?

    public init() {}

    public func replace(_ value: Frame) {
        lock.lock()
        frame = value
        lock.unlock()
    }

    public func take() -> Frame? {
        lock.lock()
        defer { frame = nil; lock.unlock() }
        return frame
    }
}
