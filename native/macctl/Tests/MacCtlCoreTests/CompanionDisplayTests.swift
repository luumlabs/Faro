import XCTest
import CoreGraphics
import CoreText
import CoreVideo
import ImageIO
import MacCtlCore

final class CompanionDisplayTests: XCTestCase {
    private let args = ["companion-video", "4294967294", "42"]

    func testOnlyAnExplicitDisplayAndActualParentAreAccepted() throws {
        let stream = try XCTUnwrap(CompanionDisplay(args, parentPID: 42))
        XCTAssertEqual(stream.display, 4294967294)
        XCTAssertEqual(stream.parent, 42)
        XCTAssertEqual(stream.fps, 2)
        XCTAssertEqual(CompanionDisplay(args + ["ocr"], parentPID: 42)?.fps, 1)
        XCTAssertNil(CompanionDisplay(args, parentPID: 41))
        for invalid in [[], ["companion-video"], ["serve", "1", "42"], args + ["full"], args + ["ocr", "ocr"],
                        ["companion-video", "3", "0"], ["companion-video", "42", "1"]] {
            XCTAssertNil(CompanionDisplay(invalid, parentPID: 42))
        }
        for id in ["0", "-1", "+1", "11 ", " 2", "0x123", "3.2", "", "4294967296"] {
            XCTAssertNil(CompanionDisplay(["companion-video", id, "42"], parentPID: 42))
        }
        XCTAssertTrue(CompanionDisplay.isDesktop("com.faro.desktop"))
        XCTAssertTrue(CompanionDisplay.isDesktop("com.faro.desktop.preview"))
        XCTAssertTrue(CompanionDisplay.isDesktop("com.github.Electron"))
        XCTAssertFalse(CompanionDisplay.isDesktop("com.faro.desktopOther"))
        XCTAssertFalse(CompanionDisplay.isDesktop(nil))
    }

    func testDesktopHelperAndProtectedWindowsCannotEnterVideo() throws {
        let stream = try XCTUnwrap(CompanionDisplay(args, parentPID: 42))
        let deny = DenyList.standard(env: "org.test.extra")
        for (pid, name) in [(42, "other"), (34, "other"), (3, "com.faro.desktop.helper"), (4, "com.apple.Passwords"),
                            (5, "com.apple.systempreferences"), (6, "org.test.extra"), (7, "com.1password.app")] {
            XCTAssertTrue(stream.exclude(pid: Int32(pid), ownPID: 34, bundle: name, deny: deny, accessibility: true))
        }
        XCTAssertTrue(stream.exclude(pid: 30, ownPID: 34, bundle: "com.apple.Safari", deny: deny, accessibility: false))
        XCTAssertFalse(stream.exclude(pid: 30, ownPID: 34, bundle: "com.apple.TextEdit", deny: deny, accessibility: false))
        for page in ["https://login.1password.eu", "https://pass.proton.me", "https://keepersecurity.com.au",
                     "https://www.passwords.google.com", "about:logins", "chrome://password-manager",
                     "moz-extension://uuid", "https://icloud.com.cn.", "https://bitwarden.com:443"] {
            XCTAssertTrue(CompanionDisplay.privatePage(page))
        }
        XCTAssertFalse(CompanionDisplay.privatePage("https://notbitwarden.com"))
        XCTAssertFalse(CompanionDisplay.privatePage("https://bitwarden.com.example.org"))
    }

    func testDisplayFitUsesBothLimitsAndDoesNotStretch() throws {
        for (w, h, expectedW, expectedH) in [(3840, 2160, 1344, 756), (1920, 1200, 1344, 840),
                                              (1080, 1920, 504, 896), (800, 600, 800, 600)] {
            let size = try XCTUnwrap(CompanionDisplay.fit(width: w, height: h))
            XCTAssertEqual(size.width, expectedW)
            XCTAssertEqual(size.height, expectedH)
        }
        XCTAssertNil(CompanionDisplay.fit(width: -1, height: 800))
        XCTAssertNil(CompanionDisplay.fit(width: 1080, height: 0))
    }

    func testTheWindowInFrontGoesAtItsRealSizeOrWhatIsAroundThePointer() throws {
        let display = CGRect(x: -1728, y: 0, width: 1728, height: 1117)
        func close(_ window: CGRect?, _ pointer: CGPoint? = nil, scale: CGFloat = 2) -> CompanionDisplay.Close? {
            CompanionDisplay.close(window: window, pointer: pointer, display: display, width: Int(display.width * scale), height: Int(display.height * scale))
        }
        let small = CGRect(x: -1528, y: 100, width: 700, height: 420)
        XCTAssertEqual(close(small)?.box, CGRect(x: 400, y: 200, width: 1400, height: 840))
        XCTAssertEqual(close(small)?.of, .window)
        // Part of it off the display is not in the frame.
        XCTAssertEqual(close(small.offsetBy(dx: -400, dy: 0))?.box, CGRect(x: 0, y: 200, width: 1000, height: 840))
        let large = CGRect(x: -1728, y: 38, width: 1728, height: 1079)
        let around = try XCTUnwrap(close(large, CGPoint(x: -1000, y: 500)))
        XCTAssertEqual(around.of, .pointer)
        XCTAssertEqual(around.box, CGRect(x: 736, y: 550, width: 1440, height: 900))
        // At a corner it stays inside the window; elsewhere than on it there is nothing around the pointer to show.
        XCTAssertEqual(close(large, CGPoint(x: -1720, y: 45))?.box, CGRect(x: 0, y: 76, width: 1440, height: 900))
        XCTAssertNil(close(large, CGPoint(x: 40, y: 45))?.box)
        XCTAssertEqual(close(large)?.window, CGRect(x: 0, y: 76, width: 3456, height: 2158))
        // A display whose whole is already sharp has nothing closer.
        XCTAssertNil(CompanionDisplay.close(window: CGRect(x: 0, y: 0, width: 600, height: 400), pointer: nil, display: CGRect(x: 0, y: 0, width: 1280, height: 800), width: 1280, height: 800)?.box)
        XCTAssertNil(close(nil))
        XCTAssertNil(close(display.offsetBy(dx: 3000, dy: 0)))
        for (w, h, expectedW, expectedH) in [(3456, 2234, 3456, 2234), (6016, 3384, 3456, 1944), (2160, 3840, 1944, 3456), (1280, 800, 1280, 800)] {
            let size = try XCTUnwrap(CompanionDisplay.grain(width: w, height: h))
            XCTAssertEqual([size.width, size.height], [expectedW, expectedH])
        }
    }

    func testAPrivatePageLeavesItsBrowserOutOnlyWhileItIsThere() {
        var out = CompanionBrowsersOut()
        var pages: [Int32: String] = [70: "https://example.com"]
        let shows = { (pid: Int32, _: String) in pages[pid].map { !CompanionDisplay.privatePage($0) } ?? false }
        XCTAssertFalse(out.returns(at: 0, shows: shows), "nothing is out")
        pages[70] = "https://bitwarden.com"
        out.set([70: "com.apple.Safari"])
        XCTAssertFalse(out.returns(at: 1, shows: shows))
        // The same app, in the same place, goes to another page.
        pages[70] = "https://example.com/other"
        XCTAssertFalse(out.returns(at: 1.4, shows: shows), "not looked at on every frame")
        XCTAssertTrue(out.returns(at: 2, shows: shows))
        out.set([:])
        XCTAssertFalse(out.returns(at: 9, shows: shows))
    }

    func testWhatIsHiddenIsSaidWithoutSayingWhat() throws {
        let deny = DenyList.standard(env: nil)
        for bundle in ["com.1password.app", "com.apple.Passwords", "com.apple.systempreferences"] {
            XCTAssertTrue(CompanionDisplay.secret(bundle, deny: deny, accessibility: true))
        }
        XCTAssertTrue(CompanionDisplay.secret("com.apple.Safari", deny: deny, accessibility: false))
        // Not Faro itself, nor the system's own surfaces: nothing of hers is missing there.
        for bundle in ["com.faro.desktop", "com.apple.dock", "com.apple.controlcenter", "com.apple.TextEdit", "com.apple.Safari"] {
            XCTAssertFalse(CompanionDisplay.secret(bundle, deny: deny, accessibility: true))
        }
        let request = try XCTUnwrap(CompanionDisplay(args + ["ocr"], parentPID: 42))
        let context = try XCTUnwrap(CGContext(data: nil, width: 1024, height: 576, bitsPerComponent: 8,
            bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue))
        let packet = try XCTUnwrap(request.packet(try XCTUnwrap(context.makeImage())) { _ in ["Hola"] })
        XCTAssertNil(try parse(packet)["hidden"])
        let hiding = try parse(CompanionDisplay.hiding(packet))
        XCTAssertEqual(hiding["hidden"] as? Bool, true)
        XCTAssertEqual(hiding["text"] as? String, "Hola")
        XCTAssertEqual(String(decoding: try CompanionDisplay.hiding(nil), as: UTF8.self), "{\"hidden\":true}\n")
    }

    func testLossOfDisplayLockSwitchAndSleepAlwaysEndTheSession() throws {
        let request = try XCTUnwrap(CompanionDisplay(args, parentPID: 42))
        let selected = CGRect(x: -1440, y: 150, width: 1440, height: 900)
        func active(parent: Int32 = 42, awake: Bool = true, screen: Bool = true,
                    frame: CGRect? = nil, console: Bool? = true, locked: Bool = false) -> Bool {
            request.sessionActive(parentPID: parent, active: screen, asleep: !awake, initial: selected,
                                  current: frame ?? selected, onConsole: console, locked: locked)
        }
        XCTAssertTrue(active())
        XCTAssertFalse(active(parent: 1))
        XCTAssertFalse(active(awake: false))
        XCTAssertFalse(active(screen: false))
        XCTAssertFalse(active(console: nil))
        XCTAssertFalse(active(console: false))
        XCTAssertFalse(active(locked: true))
        XCTAssertFalse(active(frame: selected.offsetBy(dx: 1440, dy: 0)))
        XCTAssertFalse(active(frame: .zero))
    }

    func testBrowserPageRequiresAReadingOlderThanTheCapturedPixels() {
        var fence = CompanionPageFence<String>()
        let first: Set = ["tabA"]
        let other: Set = ["tabB"]
        let both = first.union(other)
        fence.observe(first, at: 20)
        XCTAssertFalse(fence.accepts(first, captured: 0, now: 30))
        XCTAssertFalse(fence.accepts(first, captured: 19, now: 30))
        XCTAssertFalse(fence.accepts(first, captured: 31, now: 30))
        XCTAssertTrue(fence.accepts(first, captured: 21, now: 30))
        XCTAssertFalse(fence.accepts(other, captured: 32, now: 42))
        XCTAssertFalse(fence.accepts(other, captured: 41, now: 50))
        XCTAssertTrue(fence.accepts(other, captured: 43, now: 50))
        XCTAssertFalse(fence.accepts(both, captured: 54, now: 60))
        XCTAssertFalse(fence.accepts([], captured: 64, now: 70))
        XCTAssertFalse(fence.accepts([], captured: 64, now: 80))
        XCTAssertTrue(fence.accepts([], captured: 81, now: 90))
        let publicPlace = "https://example.com"
        XCTAssertTrue(CompanionDisplay.confirmsPublicPage(publicPlace, now: publicPlace))
        XCTAssertFalse(CompanionDisplay.confirmsPublicPage(publicPlace, now: "https://bitwarden.com"))
        XCTAssertFalse(CompanionDisplay.confirmsPublicPage(publicPlace, now: nil))
        XCTAssertFalse(CompanionDisplay.confirmsPublicPage("about:logins", now: "about:logins"))
    }

    func testSlowFreshSampleCannotReplaceNewerStreamPixels() {
        let frames = LatestDisplayFrame<String>()
        XCTAssertTrue(frames.replace("new", displayTime: 145))
        XCTAssertFalse(frames.replace("late", displayTime: 122))
        XCTAssertEqual(frames.take()?.0, "new")
        XCTAssertFalse(frames.replace("previous filter", displayTime: 141))
        XCTAssertNil(frames.take())
        XCTAssertTrue(frames.replace("fresh", displayTime: 160))
        XCTAssertEqual(frames.take()?.0, "fresh")
    }

    func testTransientProtectedProcessesCannotEnterAnyFilterGeneration() throws {
        let stream = try XCTUnwrap(CompanionDisplay(args, parentPID: 42))
        func owners(_ apps: [Int32: String], trusted: Bool = true) -> [Int32: String] {
            stream.allowed(apps.map { AppRecord(name: "", bundleId: $0.value, pid: $0.key) },
                           ownPID: 34, deny: .standard(env: "org.test.private"), accessibility: trusted)
        }
        let original: [Int32: String] = [42: "com.faro.desktop", 34: "com.faro.macctl", 9: "com.apple.TextEdit"]
        let first = owners(original)
        XCTAssertEqual(first, [9: "com.apple.TextEdit"])
        // Both a fast open/close between refreshes and a refresh *while open* exclude the app.
        for bundle in ["com.apple.Passwords", "com.apple.Passwords.helper", "org.test.private", "com.1password.app",
                       "com.apple.notificationcenterui", "com.apple.dock", "com.apple.controlcenter", ""] {
            XCTAssertNil(first[70])
            XCTAssertEqual(owners(original.merging([70: bundle]) { _, new in new }), first)
        }
        var changed = original
        changed[70] = "com.apple.Safari"
        XCTAssertNil(owners(changed, trusted: false)[70])
        XCTAssertEqual(owners(changed)[70], "com.apple.Safari")
        changed[70] = "com.apple.Passwords"
        XCTAssertNil(owners(changed)[70])
        let conflicting = [AppRecord(name: "", bundleId: "com.apple.TextEdit", pid: 9),
                           AppRecord(name: "", bundleId: "com.apple.Preview", pid: 9)]
        XCTAssertTrue(stream.allowed(conflicting, ownPID: 34, deny: .standard(env: nil), accessibility: true).isEmpty)
    }

    func testIdleHeartbeatsSkipFreshInspectionAndARefusalDropsOldPixels() throws {
        var encoder = CompanionDisplayEncoder(try XCTUnwrap(CompanionDisplay(args, parentPID: 42)))
        let surfaces = LatestDisplayFrame<CVPixelBuffer>()
        var inspections = 0
        surfaces.replace(try fixture("Fixture"), displayTime: 45)
        let first = try XCTUnwrap(encoder.tick(surfaces, at: 0) { stamp in
            XCTAssertEqual(stamp, 45)
            inspections += 1
        })
        XCTAssertEqual(encoder.delay(at: 0.1), 0.3, accuracy: 0.0001)
        for second in 1...60 {
            XCTAssertEqual(try encoder.tick(surfaces, at: Double(second)) { _ in inspections += 1 }, first)
        }
        XCTAssertEqual(inspections, 1)
        surfaces.replace(try fixture("Do not publish"))
        XCTAssertThrowsError(try encoder.tick(surfaces, at: 61) { _ in
            inspections += 1
            throw CompanionDisplayEncoder.Failure.unusableFrame
        })
        XCTAssertEqual(inspections, 2)
        XCTAssertNil(try encoder.tick(surfaces, at: 62))
        surfaces.replace(try fixture())
        XCTAssertNotNil(try encoder.tick(surfaces, at: 63))
        encoder.invalidate()
        XCTAssertNil(try encoder.tick(surfaces, at: 65))
    }

    /// The same BGRA surface format as the stream, drawn entirely in memory. No display APIs.
    private func fixture(_ text: String = "", width: Int = 1024, height: Int = 576) throws -> CVPixelBuffer {
        var raw: CVPixelBuffer?
        let attrs = [kCVPixelBufferCGBitmapContextCompatibilityKey: true,
                     kCVPixelBufferCGImageCompatibilityKey: true] as CFDictionary
        XCTAssertEqual(CVPixelBufferCreate(nil, width, height, kCVPixelFormatType_32BGRA, attrs, &raw), kCVReturnSuccess)
        let buffer = try XCTUnwrap(raw)
        CVPixelBufferLockBaseAddress(buffer, [])
        defer { CVPixelBufferUnlockBaseAddress(buffer, []) }
        let context = try XCTUnwrap(CGContext(data: CVPixelBufferGetBaseAddress(buffer), width: width, height: height,
            bitsPerComponent: 8, bytesPerRow: CVPixelBufferGetBytesPerRow(buffer), space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.premultipliedFirst.rawValue))
        context.setFillColor(CGColor(gray: 1, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        let label = NSAttributedString(string: text, attributes: [
            NSAttributedString.Key(kCTFontAttributeName as String): CTFontCreateWithName("Helvetica-Bold" as CFString, 58, nil),
            NSAttributedString.Key(kCTForegroundColorAttributeName as String): CGColor(gray: 0, alpha: 1),
        ])
        context.textPosition = CGPoint(x: 84, y: 285)
        CTLineDraw(CTLineCreateWithAttributedString(label), context)
        return buffer
    }

    private func parse(_ data: Data) throws -> [String: Any] {
        XCTAssertEqual(data.last, 10)
        XCTAssertEqual(data.filter { $0 == 10 }.count, 1)
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        XCTAssertEqual(json["width"] as? Int, 1024)
        XCTAssertEqual(json["height"] as? Int, 576)
        return json
    }

    func testRealJPEGEncoderKeepsOnlyNewestSurfaceAndRepeatsIdleFrame() throws {
        var encoder = CompanionDisplayEncoder(try XCTUnwrap(CompanionDisplay(args, parentPID: 42)))
        let surfaces = LatestDisplayFrame<CVPixelBuffer>()
        XCTAssertNil(try encoder.tick(surfaces, at: 0))
        let other = try fixture(width: 400, height: 300)
        for _ in 0..<1000 { surfaces.replace(other) }
        surfaces.replace(try fixture("SCREEN SAMPLE 12345"))
        let first = try XCTUnwrap(encoder.tick(surfaces, at: 0))
        let packet = try parse(first)
        XCTAssertEqual(Set(packet.keys), ["jpeg", "width", "height"])
        let bytes = try XCTUnwrap(Data(base64Encoded: try XCTUnwrap(packet["jpeg"] as? String)))
        XCTAssertEqual(Array(bytes.prefix(3)), [0xff, 0xd8, 0xff])
        let source = try XCTUnwrap(CGImageSourceCreateWithData(bytes as CFData, nil))
        let decoded = try XCTUnwrap(CGImageSourceCreateImageAtIndex(source, 0, nil))
        XCTAssertEqual(decoded.width, 1024)
        XCTAssertEqual(decoded.height, 576)
        XCTAssertNil(try encoder.tick(surfaces, at: 0.3))
        XCTAssertEqual(try encoder.tick(surfaces, at: 0.5), first)
        surfaces.replace(try fixture())
        XCTAssertNotEqual(try encoder.tick(surfaces, at: 1), first)
        surfaces.replace(try fixture(width: 3457))
        XCTAssertThrowsError(try encoder.tick(surfaces, at: 1.5))
        XCTAssertNil(try encoder.tick(surfaces, at: 2))
    }

    func testTheWholeIsReducedAndItsCloseUpKeepsEveryPixel() throws {
        var encoder = CompanionDisplayEncoder(try XCTUnwrap(CompanionDisplay(args, parentPID: 42)))
        let surfaces = LatestDisplayFrame<CVPixelBuffer>()
        surfaces.replace(try fixture("SCREEN SAMPLE", width: 3456, height: 2234))
        let line = try XCTUnwrap(encoder.tick(surfaces, at: 0, close: { width, height in
            CompanionDisplay.close(window: CGRect(x: 20, y: 1000, width: 500, height: 100), pointer: nil, display: CGRect(x: 0, y: 0, width: 1728, height: 1117), width: width, height: height)
        }))
        let packet = try XCTUnwrap(JSONSerialization.jsonObject(with: line) as? [String: Any])
        XCTAssertEqual([packet["width"] as? Int, packet["height"] as? Int], [1344, 869])
        let detail = try XCTUnwrap(packet["detail"] as? [String: Any])
        XCTAssertEqual([detail["width"] as? Int, detail["height"] as? Int], [1000, 200])
        XCTAssertEqual(detail["of"] as? String, "window")
        for (jpeg, width) in [(packet["jpeg"], 1344), (detail["jpeg"], 1000)] {
            let source = try XCTUnwrap(CGImageSourceCreateWithData(try XCTUnwrap(Data(base64Encoded: try XCTUnwrap(jpeg as? String))) as CFData, nil))
            XCTAssertEqual(CGImageSourceCreateImageAtIndex(source, 0, nil)?.width, width)
        }
    }

    func testRealVisionOCRRecognizesSyntheticSurfaceAndClearsOnBlank() throws {
        var encoder = CompanionDisplayEncoder(try XCTUnwrap(CompanionDisplay(args + ["ocr"], parentPID: 42)))
        let surfaces = LatestDisplayFrame<CVPixelBuffer>()
        surfaces.replace(try fixture("SCREEN SAMPLE 12345"))
        let first = try XCTUnwrap(encoder.tick(surfaces, at: 0))
        let result = try parse(first)
        XCTAssertEqual(Set(result.keys), ["text", "width", "height"])
        let text = try XCTUnwrap(result["text"] as? String).uppercased()
        XCTAssertTrue(text.contains("SAMPLE"))
        XCTAssertTrue(text.contains("12345"))
        XCTAssertNil(try encoder.tick(surfaces, at: 0.5))
        XCTAssertEqual(try encoder.tick(surfaces, at: 1), first)
        surfaces.replace(try fixture())
        let blank = try parse(try XCTUnwrap(encoder.tick(surfaces, at: 2)))
        XCTAssertEqual(blank["text"] as? String, "")
        XCTAssertNil(blank["jpeg"])
    }

    func testTextProtocolEscapesRowsAndNeverFallsBackToJPEG() throws {
        let request = try XCTUnwrap(CompanionDisplay(args + ["ocr"], parentPID: 42))
        let context = try XCTUnwrap(CGContext(data: nil, width: 1024, height: 576, bitsPerComponent: 8,
            bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue))
        let image = try XCTUnwrap(context.makeImage())
        let rows = ["  Abrir    \"Archivo\"  ", "\t", "Vista\\1\nVolver", String(repeating: "abc", count: 3000)]
        let data = try XCTUnwrap(request.packet(image) { _ in rows })
        let text = try XCTUnwrap(try parse(data)["text"] as? String)
        XCTAssertTrue(text.hasPrefix("Abrir \"Archivo\"\nVista\\1 Volver\n"))
        XCTAssertEqual(text.utf16.count, 3000)
        XCTAssertThrowsError(try request.packet(image) { _ in throw CompanionDisplayEncoder.Failure.unusableFrame })
    }
}
