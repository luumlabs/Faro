import XCTest
@testable import MacCtlCore

final class AppMakeTests: XCTestCase {
    func testWhatAnAppIsMadeWith() {
        XCTAssertEqual(AppMake.of(bundleId: "com.apple.TextEdit", info: ["CFBundleName": "TextEdit"], frameworks: []), .native)
        XCTAssertEqual(AppMake.of(bundleId: "com.google.Chrome", info: [:], frameworks: []), .chromium)
        XCTAssertEqual(AppMake.of(bundleId: "test.chat", info: [:], frameworks: ["Squirrel.framework", "Electron Framework.framework"]), .chromium)
        // Every Catalyst app says which devices it is for; no AppKit app does.
        XCTAssertEqual(AppMake.of(bundleId: "test.mensajes", info: ["UIDeviceFamily": [6]], frameworks: []), .ported)
        XCTAssertEqual(AppMake.of(bundleId: "test.ipad", info: ["LSRequiresIPhoneOS": true], frameworks: []), .ported)
        XCTAssertEqual(AppMake.of(bundleId: "com.apple.finder", info: [:], frameworks: []), .ported)
        XCTAssertEqual(AppMake.of(bundleId: "test.flutter", info: [:], frameworks: ["FlutterMacOS.framework"]), .ported)
    }
}
