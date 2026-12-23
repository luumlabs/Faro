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
        let id = bundle.lowercased()
        // A notification or a task-switcher thumbnail can repeat a protected app's content.
        let systemSurface = ["com.apple.notificationcenterui", "com.apple.controlcenter", "com.apple.windowmanager",
                             "com.apple.dock", "com.apple.systemuiserver", "com.apple.screencaptureui"]
        return pid <= 1 || pid == parent || pid == ownPID || id.isEmpty || Self.isDesktop(bundle) ||
            id.contains(".helper.") || id.hasSuffix(".helper") || id.hasPrefix("com.apple.webkit.") ||
            systemSurface.contains(id) || Self.guarded(bundle, deny: deny, accessibility: accessibility)
    }

    private static func guarded(_ bundle: String, deny: DenyList, accessibility: Bool) -> Bool {
        let id = bundle.lowercased()
        return deny.isDenied(id) || deny.entries.contains { id.hasPrefix($0 + ".") } ||
            ProtectedPanes.isSettings(bundle) || (!accessibility && WebPage.isBrowser(bundle))
    }

    /// Left out for what it shows of hers: Faro can say that something is hidden there. Not for being Faro itself.
    public static func secret(_ bundle: String, deny: DenyList, accessibility: Bool) -> Bool {
        !isDesktop(bundle) && !bundle.lowercased().hasPrefix("com.faro.") && guarded(bundle, deny: deny, accessibility: accessibility)
    }

    /// ScreenCaptureKit is given only these exact running applications. A process launched
    /// between frames starts out invisible. A missing or conflicting identity is never inferred.
    public func allowed(_ apps: [AppRecord], ownPID: Int32, deny: DenyList, accessibility: Bool) -> [Int32: String] {
        var admitted = [Int32: String]()
        var blocked = Set<Int32>()
        for app in apps {
            guard !blocked.contains(app.pid), let id = app.bundleId, admitted[app.pid] == nil || admitted[app.pid] == id,
                  !exclude(pid: app.pid, ownPID: ownPID, bundle: id, deny: deny, accessibility: accessibility)
            else {
                blocked.insert(app.pid)
                admitted.removeValue(forKey: app.pid)
                continue
            }
            admitted[app.pid] = id
        }
        return admitted
    }

    public static func fit(width: Int, height: Int) -> (width: Int, height: Int)? {
        guard width > 0, height > 0 else { return nil }
        let ratio = min(1, 1344 / Double(width), 896 / Double(height))
        return (max(1, Int((Double(width) * ratio).rounded())), max(1, Int((Double(height) * ratio).rounded())))
    }

    /// What the stream asks for: the display's own pixels, so that small text can be read, within what a frame may weigh.
    public static func grain(width: Int, height: Int) -> (width: Int, height: Int)? {
        guard width > 0, height > 0 else { return nil }
        let ratio = min(1, 3456 / Double(max(width, height)))
        return (max(1, Int((Double(width) * ratio).rounded())), max(1, Int((Double(height) * ratio).rounded())))
    }

    /// What goes beside the picture of the whole at its real size: the window in front, or what is around her pointer
    /// when that window is too much. In pixels of the frame.
    public struct Close: Equatable, Sendable {
        public enum Of: String, Sendable { case window, pointer }
        public let window: CGRect
        public var box: CGRect?
        public var of = Of.window
    }

    /// `window`, `pointer` and `display` in points of the screen; the frame is `width` × `height` pixels of that display.
    public static func close(window: CGRect?, pointer: CGPoint?, display: CGRect, width: Int, height: Int) -> Close? {
        guard let window, display.width > 0, display.height > 0, let whole = fit(width: width, height: height) else { return nil }
        let x = CGFloat(width) / display.width, y = CGFloat(height) / display.height
        func pixels(_ r: CGRect) -> CGRect { CGRect(x: (r.minX - display.minX) * x, y: (r.minY - display.minY) * y, width: r.width * x, height: r.height * y) }
        let frame = CGRect(x: 0, y: 0, width: width, height: height)
        let all = pixels(window).intersection(frame).integral.intersection(frame)
        guard all.width >= 64, all.height >= 64 else { return nil }
        var close = Close(window: all)
        // The whole is as sharp already.
        if Double(whole.width) >= Double(width) * 0.9 { return close }
        if max(all.width, all.height) <= 1568, all.width * all.height <= 1_300_000 {
            close.box = all
            return close
        }
        guard let pointer else { return close }
        let at = CGPoint(x: (pointer.x - display.minX) * x, y: (pointer.y - display.minY) * y)
        guard all.contains(at) else { return close }
        let size = CGSize(width: min(1440, all.width), height: min(900, all.height))
        close.of = .pointer
        close.box = CGRect(x: min(max(all.minX, at.x - size.width / 2), all.maxX - size.width).rounded(),
                           y: min(max(all.minY, at.y - size.height / 2), all.maxY - size.height).rounded(), width: size.width, height: size.height).integral
        return close
    }

    public func sessionActive(parentPID: Int32, active: Bool, asleep: Bool, initial: CGRect,
                              current: CGRect, onConsole: Bool?, locked: Bool) -> Bool {
        parentPID == parent && active && !asleep && onConsole == true && !locked &&
            !initial.isEmpty && initial == current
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

    public static func confirmsPublicPage(_ place: String?, now: String?) -> Bool {
        guard let place, let now, !place.isEmpty, place == now else { return false }
        return !privatePage(place)
    }

    /// In OCR mode the JPEG encoder is unreachable, even if recognition fails or finds no text.
    public func packet(_ image: CGImage, close: Close? = nil, recognize: (CGImage) throws -> [String]) throws -> Data? {
        guard image.width <= 3456, image.height <= 3456, let size = Self.fit(width: image.width, height: image.height) else { return nil }
        var object: [String: Any] = ["width": size.width, "height": size.height]
        if ocr {
            var text = ""
            var remaining = 3000
            // The words of the window in front, from its real pixels.
            for row in try recognize(close.flatMap { image.cropping(to: $0.window) } ?? image) {
                let line = row.split(whereSeparator: \.isWhitespace).joined(separator: " ")
                if line.isEmpty { continue }
                if !text.isEmpty { text.append("\n"); remaining -= 1 }
                for c in line {
                    let count = c.utf16.count
                    if count > remaining { break }
                    remaining -= count
                    text.append(c)
                }
                if remaining <= 1 { break }
            }
            object["text"] = text
        } else {
            guard let whole = Self.scaled(image, width: size.width, height: size.height), let jpeg = Self.jpeg(whole) else { return nil }
            object["jpeg"] = jpeg
            if let close, let box = close.box, let part = image.cropping(to: box), let jpeg = Self.jpeg(part) {
                object["detail"] = ["jpeg": jpeg, "width": part.width, "height": part.height, "of": close.of.rawValue]
            }
        }
        return try Self.line(object)
    }

    private static func line(_ object: [String: Any]) throws -> Data {
        var line = try JSONSerialization.data(withJSONObject: object, options: [.withoutEscapingSlashes])
        line.append(10)
        return line
    }

    /// The same packet, saying that there are private windows on the display that it does not show. Without one,
    /// there is nothing else on the display to show.
    public static func hiding(_ packet: Data?) throws -> Data {
        guard let packet else { return try line(["hidden": true]) }
        return packet.dropLast(2) + Data(",\"hidden\":true}\n".utf8)
    }
    /// What was sent last is still how it is.
    public static let same = Data("{\"same\":true}\n".utf8)

    private static func jpeg(_ image: CGImage) -> String? {
        guard let encoded = LiveFrameImage.encode(image), encoded.mime == "image/jpeg", encoded.data.count < 2_000_000 else { return nil }
        return encoded.data.base64EncodedString()
    }

    private static func scaled(_ image: CGImage, width: Int, height: Int) -> CGImage? {
        if image.width == width, image.height == height { return image }
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
              let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
        context.interpolationQuality = .high
        context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        return context.makeImage()
    }
}

/// The browsers that are left out while they show a private page. A page changes without the app being launched or
/// brought forward again: each is looked at again until everything it shows can be seen.
public struct CompanionBrowsersOut: Sendable {
    public private(set) var browsers = [Int32: String]()
    private var looked = -TimeInterval.infinity

    public init() {}

    public mutating func set(_ now: [Int32: String]) { browsers = now }

    /// Whether one of them can be shown again. `shows`: whether all of what a browser has on the display is public.
    public mutating func returns(at now: TimeInterval, shows: (Int32, String) -> Bool) -> Bool {
        guard !browsers.isEmpty, now - looked >= 0.9 else { return false }
        looked = now
        return browsers.contains { shows($0.key, $0.value) }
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

    public mutating func invalidate() {
        packet = nil
        lastTick = nil
    }

    public func delay(at now: TimeInterval) -> TimeInterval {
        guard let lastTick else { return 0 }
        return max(0, (lastTick + 0.8 / Double(request.fps)) - now)
    }

    /// `close`: the part of a frame of that size that matters now.
    public mutating func tick(_ frames: LatestDisplayFrame<CVPixelBuffer>, at now: TimeInterval,
                              beforeEncode: (UInt64) throws -> Void = { _ in },
                              close: (Int, Int) -> CompanionDisplay.Close? = { _, _ in nil }) throws -> Data? {
        guard delay(at: now) == 0 else { return nil }
        if let (buffer, displayTime) = frames.take() {
            // An unusable replacement invalidates the old frame. Never replay it after a failure.
            packet = nil
            try beforeEncode(displayTime)
            var image: CGImage?
            guard VTCreateCGImageFromCVPixelBuffer(buffer, options: nil, imageOut: &image) == noErr, let image,
                  let encoded = try request.packet(image, close: close(image.width, image.height), recognize: Self.recognize) else { throw Failure.unusableFrame }
            packet = encoded
        }
        if packet != nil { lastTick = now }
        return packet
    }

    private static let languages: [String] = {
        let recognition = VNRecognizeTextRequest()
        recognition.recognitionLevel = .fast
        let available = (try? recognition.supportedRecognitionLanguages()) ?? []
        return ["es", "en"].compactMap { code in available.first { $0 == code || $0.hasPrefix(code + "-") } }
    }()

    private static func recognize(_ image: CGImage) throws -> [String] {
        let recognition = VNRecognizeTextRequest()
        recognition.recognitionLevel = .fast
        recognition.usesLanguageCorrection = false
        if !languages.isEmpty { recognition.recognitionLanguages = languages }
        try VNImageRequestHandler(cgImage: image, options: [:]).perform([recognition])
        return (recognition.results ?? []).compactMap { $0.topCandidates(1).first?.string }
    }
}

/// One pending surface and one in use. An expensive OCR pass or a slow pipe never queues more work.
public final class LatestDisplayFrame<Frame>: @unchecked Sendable {
    private let lock = NSLock()
    private var frame: (Frame, UInt64)?
    private var newest: UInt64 = 0

    public init() {}

    /// A one-shot request can finish after the running stream has supplied newer pixels.
    /// Preserve the most recent timestamp even after the encoder has taken that frame.
    @discardableResult
    public func replace(_ value: Frame, displayTime: UInt64 = 0) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        guard displayTime == 0 || displayTime >= newest else { return false }
        newest = max(displayTime, newest)
        frame = (value, displayTime)
        return true
    }

    public func take() -> (Frame, UInt64)? {
        lock.lock()
        defer { frame = nil; lock.unlock() }
        return frame
    }
}

/// A browser can switch tabs without changing process or window. A sampled image can
/// only be used for pages already observed before its WindowServer display timestamp.
public struct CompanionPageFence<Page: Hashable> {
    public private(set) var pages = Set<Page>()
    private var observedAt: UInt64 = 0

    public init() {}

    public mutating func observe(_ current: Set<Page>, at now: UInt64) {
        pages = current
        observedAt = now
    }

    public mutating func accepts(_ current: Set<Page>, captured: UInt64, now: UInt64) -> Bool {
        let stable = current == pages && ((current.isEmpty && observedAt == 0) || (captured > observedAt && captured <= now))
        if current != pages { observe(current, at: now) }
        return stable
    }
}
