import XCTest
@testable import MacCtlCore

final class WindowDiagnosticsTests: XCTestCase {
    /// The window a click would go to, as the window server says it: by the frames, but for the clear windows.
    private func hit(_ windows: [WindowSnapshot], clear: Set<UInt32> = []) -> (Double, Double) -> UInt32? {
        { x, y in windows.first { !clear.contains($0.id) && $0.x <= x && x < $0.x + $0.width && $0.y <= y && y < $0.y + $0.height }?.id }
    }

    func testAClearWindowOverTheWholeDisplayCoversNothing() {
        // Notification Center while a banner is up: a window as large as the display, that lets clicks through but on the banner.
        let windows = [
            WindowSnapshot(id: 900, pid: 55, appName: "Notification Center", bundleId: "com.apple.notificationcenterui", title: nil, x: 0, y: 0, width: 2560, height: 1440, layer: 23, alpha: 1, isRegular: false),
            WindowSnapshot(id: 10, pid: 100, appName: "Google Chrome", bundleId: "com.google.Chrome", title: "Inbox", x: 0, y: 0, width: 1200, height: 800, layer: 0, alpha: 1, isRegular: true),
        ]
        func diagnose(point: (Double, Double)?, clear: Set<UInt32>) -> TargetWindowDiagnosis {
            WindowDiagnostics.diagnose(
                windows: windows,
                targetPid: 100,
                targetAppName: "Google Chrome",
                targetBundleId: "com.google.Chrome",
                targetWindowId: 10,
                targetWindowBounds: PointRect(x: 0, y: 0, width: 1200, height: 800),
                targetWindowTitle: "Inbox",
                targetMinimized: false,
                targetHidden: false,
                frontmostPid: 100,
                point: point,
                hit: hit(windows, clear: clear),
                deny: DenyList.standard(env: nil)
            )
        }
        XCTAssertNil(diagnose(point: (200, 200), clear: [900]).coveredBy)
        XCTAssertNil(diagnose(point: nil, clear: [900]).coveredBy)
        XCTAssertTrue(diagnose(point: nil, clear: [900]).onScreen)
        // Where the banner is, it does.
        let banner = diagnose(point: (200, 200), clear: []).coveredBy
        XCTAssertEqual(banner?.appName, "Notification Center")
        XCTAssertEqual(banner?.isOverlay, true)
    }

    func testCoveringAppReportsExactAppAndNeverItsWindowTitle() {
        let windows = [
            WindowSnapshot(id: 21, pid: 200, appName: "1Password", bundleId: "com.1password.1password", title: "Banco secreto - 1234", x: 100, y: 100, width: 400, height: 400, layer: 3, alpha: 1, isRegular: true),
            WindowSnapshot(id: 10, pid: 100, appName: "Google Chrome", bundleId: "com.google.Chrome", title: "Facturas", x: 0, y: 0, width: 1200, height: 800, layer: 0, alpha: 1, isRegular: true),
        ]
        let diag = WindowDiagnostics.diagnose(
            windows: windows,
            targetPid: 100,
            targetAppName: "Google Chrome",
            targetBundleId: "com.google.Chrome",
            targetWindowId: 10,
            targetWindowBounds: PointRect(x: 0, y: 0, width: 1200, height: 800),
            targetWindowTitle: "Facturas",
            targetMinimized: false,
            targetHidden: false,
            frontmostPid: 200,
            point: (250, 250),
            hit: hit(windows),
            deny: DenyList.standard(env: nil)
        )
        XCTAssertEqual(diag.coveredBy?.appName, "1Password")
        XCTAssertEqual(diag.coveredBy?.bundleId, "com.1password.1password")
        XCTAssertFalse(diag.summaryText.contains("Banco secreto"))
        XCTAssertFalse(diag.json.serialized().contains("Banco secreto"), "vault window title must never leave the helper")
        XCTAssertTrue(diag.summaryText.contains("1Password"))

        // A messaging app's title never leaves either.
        let msgWindows = [
            WindowSnapshot(id: 31, pid: 300, appName: "Mensajes", bundleId: "com.apple.MobileSMS", title: "Tu código es 998877", x: 50, y: 50, width: 500, height: 500, layer: 0, alpha: 1, isRegular: true),
            WindowSnapshot(id: 10, pid: 100, appName: "TextEdit", bundleId: "com.apple.TextEdit", title: "Notas.txt", x: 0, y: 0, width: 1200, height: 800, layer: 0, alpha: 1, isRegular: true),
        ]
        let msgDiag = WindowDiagnostics.diagnose(
            windows: msgWindows,
            targetPid: 100,
            targetAppName: "TextEdit",
            targetBundleId: "com.apple.TextEdit",
            targetWindowId: 10,
            targetWindowBounds: PointRect(x: 0, y: 0, width: 1200, height: 800),
            targetWindowTitle: "Notas.txt",
            targetMinimized: false,
            targetHidden: false,
            frontmostPid: 300,
            point: (200, 200),
            hit: hit(msgWindows),
            deny: DenyList.standard(env: nil)
        )
        XCTAssertEqual(msgDiag.coveredBy?.appName, "Mensajes")
        XCTAssertFalse(msgDiag.summaryText.contains("998877"))
        XCTAssertFalse(msgDiag.json.serialized().contains("998877"))

        // Nor an ordinary app's: another app's window title is never the agent's to read (a private page, a document's name).
        let finderWindows = [
            WindowSnapshot(id: 41, pid: 400, appName: "Finder", bundleId: "com.apple.finder", title: "Documentos", x: 50, y: 50, width: 500, height: 500, layer: 0, alpha: 1, isRegular: true),
            WindowSnapshot(id: 10, pid: 100, appName: "TextEdit", bundleId: "com.apple.TextEdit", title: "Notas.txt", x: 0, y: 0, width: 1200, height: 800, layer: 0, alpha: 1, isRegular: true),
        ]
        let finderDiag = WindowDiagnostics.diagnose(
            windows: finderWindows,
            targetPid: 100,
            targetAppName: "TextEdit",
            targetBundleId: "com.apple.TextEdit",
            targetWindowId: 10,
            targetWindowBounds: PointRect(x: 0, y: 0, width: 1200, height: 800),
            targetWindowTitle: "Notas.txt",
            targetMinimized: false,
            targetHidden: false,
            frontmostPid: 400,
            point: (200, 200),
            hit: hit(finderWindows),
            deny: DenyList.standard(env: nil)
        )
        XCTAssertEqual(finderDiag.coveredBy?.appName, "Finder")
        XCTAssertEqual(finderDiag.summaryText, "covered by Finder; target TextEdit is not frontmost")
        XCTAssertFalse(finderDiag.json.serialized().contains("Documentos"))
    }

    func testDiagnoseDetectsMinimizedOrOffScreenWindowAndOverlappingAppWithoutPoint() {
        let windows = [
            WindowSnapshot(id: 50, pid: 500, appName: "Slack", bundleId: "com.tinyspeck.slackmacgap", title: "General", x: 100, y: 100, width: 700, height: 600, layer: 0, alpha: 1, isRegular: true),
            WindowSnapshot(id: 10, pid: 100, appName: "Google Chrome", bundleId: "com.google.Chrome", title: "Portal", x: 120, y: 120, width: 600, height: 500, layer: 0, alpha: 1, isRegular: true),
        ]
        let occluded = WindowDiagnostics.diagnose(
            windows: windows,
            targetPid: 100,
            targetAppName: "Google Chrome",
            targetBundleId: "com.google.Chrome",
            targetWindowId: 10,
            targetWindowBounds: PointRect(x: 120, y: 120, width: 600, height: 500),
            targetWindowTitle: "Portal",
            targetMinimized: false,
            targetHidden: false,
            frontmostPid: 500,
            point: nil,
            hit: hit(windows),
            deny: DenyList.standard(env: nil)
        )
        XCTAssertEqual(occluded.coveredBy?.appName, "Slack")
        XCTAssertFalse(occluded.summaryText.contains("General"))
        XCTAssertFalse(occluded.json.serialized().contains("\"General\""))

        let minimized = WindowDiagnostics.diagnose(
            windows: [],
            targetPid: 100,
            targetAppName: "Google Chrome",
            targetBundleId: "com.google.Chrome",
            targetWindowId: 10,
            targetWindowBounds: nil,
            targetWindowTitle: "Portal",
            targetMinimized: true,
            targetHidden: false,
            frontmostPid: 500,
            point: nil,
            hit: hit([]),
            deny: DenyList.standard(env: nil)
        )
        XCTAssertFalse(minimized.onScreen)
        XCTAssertTrue(minimized.minimized)
        XCTAssertTrue(minimized.summaryText.contains("minimized"))
    }

    func testCuaFailureExtractsStructuredRefusalCodeAndFallbackEligibility() {
        let reply: [String: Any] = [
            "ok": true,
            "result": [
                "isError": true,
                "structuredContent": [
                    "code": "off_space_or_ax_unresolved",
                    "effect": "refused",
                    "escalation": ["reason": "window is on another Space", "recommended": "foreground"],
                ],
            ],
        ]
        XCTAssertEqual(CuaFailure.refusalCode(reply), "off_space_or_ax_unresolved")
        XCTAssertEqual(CuaFailure.escalation(reply)?.recommended, "foreground")
        XCTAssertTrue(CuaFailure.isRetryableCuaRefusal("lane_busy"))
        XCTAssertTrue(CuaFailure.isRetryableCuaRefusal("px_frame_mismatch"))
        XCTAssertFalse(CuaFailure.isRetryableCuaRefusal("off_space_or_ax_unresolved"))
        // Recovered foreground typing stops immediately if the person returns mid-typing (`explicitFg == false`), while explicit foreground=true stays explicit.
        XCTAssertTrue(CuaFailure.shouldStopRecoveredTyping(explicitFg: false, foreground: true, sent: 3, userActive: true))
        XCTAssertFalse(CuaFailure.shouldStopRecoveredTyping(explicitFg: false, foreground: true, sent: 0, userActive: true))
        XCTAssertFalse(CuaFailure.shouldStopRecoveredTyping(explicitFg: true, foreground: true, sent: 3, userActive: true))
    }

    func testAdditionalMessagingBundlesAndNilTargetWindowStillUseSafeTitleRedactionAndTruncation() {
        let bundles = ["desktop.WhatsApp", "org.telegram.desktop", "com.tdesktop.Telegram"]
        for bundle in bundles {
            let windows = [
                WindowSnapshot(id: 77, pid: 700, appName: "Chat", bundleId: bundle, title: "OTP 445566", x: 10, y: 10, width: 400, height: 400, layer: 0, alpha: 1, isRegular: true),
                WindowSnapshot(id: 10, pid: 100, appName: "TextEdit", bundleId: "com.apple.TextEdit", title: "Doc", x: 0, y: 0, width: 1000, height: 800, layer: 0, alpha: 1, isRegular: true),
            ]
            let diag = WindowDiagnostics.diagnose(
                windows: windows,
                targetPid: 100,
                targetAppName: "TextEdit",
                targetBundleId: "com.apple.TextEdit",
                targetWindowId: 10,
                targetWindowBounds: PointRect(x: 0, y: 0, width: 1000, height: 800),
                targetWindowTitle: "Doc",
                targetMinimized: false,
                targetHidden: false,
                frontmostPid: 700,
                point: (100, 100),
                hit: hit(windows),
                deny: DenyList.standard(env: nil)
            )
            XCTAssertEqual(diag.coveredBy?.appName, "Chat")
            XCTAssertFalse(diag.json.serialized().contains("445566"), "\(bundle) covering title must never leave the helper")

            let nilWinTarget = WindowDiagnostics.diagnose(
                windows: [],
                targetPid: 700,
                targetAppName: "Chat",
                targetBundleId: bundle,
                targetWindowId: nil,
                targetWindowBounds: nil,
                targetWindowTitle: "OTP 445566",
                targetMinimized: true,
                targetHidden: false,
                frontmostPid: 100,
                point: nil,
                hit: hit([]),
                deny: DenyList.standard(env: nil)
            )
            XCTAssertNil(nilWinTarget.windowTitle, "\(bundle) target must redact title even when targetWindowId == nil")
        }

        // Long off-screen target titles with targetWindowId == nil still pass through safeTitle trimming & 100-char truncation.
        let longTitle = "   " + String(repeating: "a", count: 140) + "   "
        let truncatedDiag = WindowDiagnostics.diagnose(
            windows: [],
            targetPid: 100,
            targetAppName: "Notes",
            targetBundleId: "com.apple.Notes",
            targetWindowId: nil,
            targetWindowBounds: nil,
            targetWindowTitle: longTitle,
            targetMinimized: true,
            targetHidden: false,
            frontmostPid: 200,
            point: nil,
            hit: hit([]),
            deny: DenyList.standard(env: nil)
        )
        XCTAssertEqual(truncatedDiag.windowTitle, String(repeating: "a", count: 100) + "…")

        // Bounds-matched off-screen/protected window id in privateWindowIds also redacts target title when targetWindowId == nil.
        let offscreenPrivate = [
            WindowSnapshot(id: 555, pid: 888, appName: "Safari", bundleId: "com.apple.Safari", title: "Vault Login", x: 50, y: 50, width: 600, height: 400, layer: 0, alpha: 0, isRegular: true),
        ]
        let privDiag = WindowDiagnostics.diagnose(
            windows: offscreenPrivate,
            targetPid: 888,
            targetAppName: "Safari",
            targetBundleId: "com.apple.Safari",
            targetWindowId: nil,
            targetWindowBounds: PointRect(x: 50, y: 50, width: 600, height: 400),
            targetWindowTitle: "Vault Login",
            targetMinimized: false,
            targetHidden: true,
            frontmostPid: 100,
            point: nil,
            hit: hit(offscreenPrivate),
            deny: DenyList.standard(env: nil),
            privateWindowIds: [555]
        )
        XCTAssertNil(privDiag.windowTitle)
    }
}
