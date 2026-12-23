import AppKit
import CoreGraphics
import Darwin
import ImageIO
import MacCtlCore
import ScreenCaptureKit
import UniformTypeIdentifiers

enum Screenshot {
    /// A display, to PNG. `hiding`: apps left out of it (browsers whose pages could not be read: Commands.screenshot).
    static func screen(out: String, maxWidth: Int, displayIndex: Int?, hiding: [pid_t] = []) async throws -> JSON {
        try Perm.requireScreenRecording()
        try PrivateInput.shared.requirePublicCapture()
        let content: SCShareableContent
        do {
            content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        } catch {
            throw mapError(error)
        }
        let mainID = CGMainDisplayID()
        let displays = content.displays.sorted { a, b in
            if a.displayID == mainID { return true }
            if b.displayID == mainID { return false }
            return CGDisplayBounds(a.displayID).origin.x < CGDisplayBounds(b.displayID).origin.x
        }
        let idx = displayIndex ?? 0
        guard idx >= 0, idx < displays.count else {
            throw MacCtlError(ErrorCode.invalidArgument, "--display \(idx) out of range (\(displays.count) display(s))")
        }
        let display = displays[idx]
        // Denied apps and Faro's own overlay never appear in a capture.
        let me = getpid()
        let denied = content.applications.filter { Safety.deny.isDenied($0.bundleIdentifier) || $0.processID == me || hiding.contains($0.processID) }
        let rect = CGDisplayBounds(display.displayID)
        let image: CGImage
        do {
            image = try await picture(SCContentFilter(display: display, excludingApplications: denied, exceptingWindows: []), rect: rect, maxWidth: maxWidth)
        } catch {
            throw mapError(error)
        }
        var o = try saved(image, rect: rect, pid: nil, to: out)
        o.set("displays", .int(displays.count))
        return o.json
    }

    /// A window by itself, to PNG: covered by others or off the current Space, too. `verify`, before it is written: it
    /// is still the window that was meant, where it was.
    @MainActor
    static func window(_ window: CGWindowInfo, out: String, maxWidth: Int, verify: () throws -> Void = {}) async throws -> JSON {
        try Perm.requireScreenRecording()
        try PrivateInput.shared.requirePublicCapture(pid: window.pid)
        let image = try await self.image(of: window, maxWidth: maxWidth)
        var o = try saved(image, rect: window.bounds, pid: window.pid, to: out, verify: verify)
        o.set("windowId", .int(Int(window.id)))
        o.set("title", .from(window.title))
        return o.json
    }

    /// Windows as ScreenCaptureKit gave them. Asking it for the list of all of them takes as long as a picture, and one
    /// kept from an earlier list is pictured as it is now, with the sheets opened since: only a window that is
    /// somewhere else, or of another size, is asked for again.
    @MainActor private static var known: [CGWindowID: (window: SCWindow, bounds: CGRect)] = [:]

    /// The pixels of a window. `pixelScale`: pixels per point, its display's if none is said.
    @MainActor
    static func image(of window: CGWindowInfo, maxWidth: Int, pixelScale: Double? = nil) async throws -> CGImage {
        func picture(_ w: SCWindow) async throws -> CGImage {
            try await self.picture(SCContentFilter(desktopIndependentWindow: w), rect: window.bounds, maxWidth: maxWidth, pixelScale: pixelScale)
        }
        if let kept = known[window.id], kept.bounds == window.bounds, kept.window.owningApplication?.processID == window.pid,
           let image = try? await picture(kept.window) { return image }
        do {
            let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
            guard let found = content.windows.first(where: { $0.windowID == window.id && $0.owningApplication?.processID == window.pid }) else {
                throw MacCtlError(ErrorCode.noWindow, "window \(window.id) is not capturable")
            }
            if known.count >= 16 { known.removeAll() }
            known[window.id] = (found, window.bounds)
            return try await picture(found)
        } catch let e as MacCtlError {
            throw e
        } catch {
            throw mapError(error)
        }
    }

    private static func picture(_ filter: SCContentFilter, rect: CGRect, maxWidth: Int, pixelScale: Double? = nil) async throws -> CGImage {
        guard rect.width >= 1, rect.height >= 1 else {
            throw MacCtlError(ErrorCode.noWindow, "capture target has an empty frame")
        }
        // Small enough that no model provider resizes it (MacCtlCore/Capture.swift): its x/y stay true.
        let size = CaptureSize.fit(width: Double(rect.width), height: Double(rect.height), pixelScale: pixelScale ?? Double(filter.pointPixelScale), maxWidth: maxWidth)
        let cfg = SCStreamConfiguration()
        cfg.width = size.width
        cfg.height = size.height
        cfg.showsCursor = false
        cfg.ignoreShadowsSingleWindow = true
        cfg.captureResolution = .best
        return try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: cfg)
    }

    /// Written for the server, with what is private in it painted over. Image pixel (px, py) maps to screen point
    /// (origin.x + px / scale, origin.y + py / scaleY).
    private static func saved(_ image: CGImage, rect: CGRect, pid: pid_t?, to out: String, verify: () throws -> Void = {}) throws -> JSONObject {
        try PrivateInput.shared.requirePublicCapture(pid: pid)
        let url = URL(fileURLWithPath: (out as NSString).expandingTildeInPath).standardizedFileURL
        let maskedImage = try PrivateInput.shared.masked(image, rect: rect, pid: pid)
        try verify()
        try writeSecurePNG(maskedImage, to: url)
        var o = JSONObject()
        o.set("path", .string(url.path))
        o.set("width", .int(image.width))
        o.set("height", .int(image.height))
        o.set("scale", .double(round4(Double(image.width) / Double(rect.width))))
        o.set("scaleY", .double(round4(Double(image.height) / Double(rect.height))))
        o.set("origin", ["x": .double(round1(Double(rect.origin.x))), "y": .double(round1(Double(rect.origin.y)))])
        o.set("frame", Windows.frameJSON(rect))
        return o
    }

    /// Encodes a screenshot into memory and writes it with O_NOFOLLOW + 0600 permissions inside a 0700 directory.
    private static func writeSecurePNG(_ image: CGImage, to url: URL) throws {
        let dir = url.deletingLastPathComponent()
        do {
            try FileManager.default.createDirectory(
                at: dir,
                withIntermediateDirectories: true,
                attributes: [.posixPermissions: 0o700]
            )
        } catch {
            throw MacCtlError(ErrorCode.invalidArgument, "cannot create directory for \(url.path): \(error.localizedDescription)")
        }
        guard let pngData = CFDataCreateMutable(nil, 0),
              let dest = CGImageDestinationCreateWithData(pngData, UTType.png.identifier as CFString, 1, nil) else {
            throw MacCtlError(ErrorCode.captureFailed, "cannot encode PNG for \(url.path)")
        }
        CGImageDestinationAddImage(dest, image, nil)
        guard CGImageDestinationFinalize(dest) else {
            throw MacCtlError(ErrorCode.captureFailed, "failed to encode PNG at \(url.path)")
        }
        let data = pngData as Data
        let fd = url.path.withCString { cPath in
            Darwin.open(cPath, O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW | O_CLOEXEC, 0o600)
        }
        guard fd >= 0 else {
            throw MacCtlError(ErrorCode.captureFailed, "cannot safely open \(url.path) (errno \(errno))")
        }
        defer { Darwin.close(fd) }
        _ = Darwin.fchmod(fd, 0o600)
        let writeOK = data.withUnsafeBytes { raw -> Bool in
            guard let base = raw.baseAddress else { return true }
            var written = 0
            while written < data.count {
                let n = Darwin.write(fd, base.advanced(by: written), data.count - written)
                if n < 0 {
                    if errno == EINTR { continue }
                    return false
                }
                if n == 0 { return false }
                written += n
            }
            return true
        }
        guard writeOK else {
            throw MacCtlError(ErrorCode.captureFailed, "failed writing PNG to \(url.path)")
        }
    }

    static func mapError(_ error: Error) -> MacCtlError {
        let ns = error as NSError
        if ns.domain == SCStreamErrorDomain, ns.code == SCStreamError.userDeclined.rawValue {
            return MacCtlError(ErrorCode.noScreenRecording, Perm.screenHint)
        }
        if !CGPreflightScreenCaptureAccess() {
            return MacCtlError(ErrorCode.noScreenRecording, Perm.screenHint)
        }
        return MacCtlError(ErrorCode.captureFailed, "screen capture failed: \(ns.localizedDescription) (\(ns.domain) \(ns.code))")
    }
}
