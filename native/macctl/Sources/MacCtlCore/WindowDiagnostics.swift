import Foundation

/// Pure window snapshot used for occlusion and target-state diagnostics without AppKit/CoreGraphics dependencies.
public struct WindowSnapshot: Sendable, Equatable {
    public var id: UInt32
    public var pid: Int32
    public var appName: String?
    public var bundleId: String?
    public var title: String?
    public var x: Double
    public var y: Double
    public var width: Double
    public var height: Double
    public var layer: Int
    public var alpha: Double
    public var isRegular: Bool

    public init(
        id: UInt32,
        pid: Int32,
        appName: String?,
        bundleId: String?,
        title: String?,
        x: Double,
        y: Double,
        width: Double,
        height: Double,
        layer: Int,
        alpha: Double,
        isRegular: Bool
    ) {
        self.id = id
        self.pid = pid
        self.appName = appName
        self.bundleId = bundleId
        self.title = title
        self.x = x
        self.y = y
        self.width = width
        self.height = height
        self.layer = layer
        self.alpha = alpha
        self.isRegular = isRegular
    }

    public var rect: PointRect { PointRect(x: x, y: y, width: width, height: height) }
}

/// Pure rectangle descriptor in screen coordinates.
public struct PointRect: Sendable, Equatable {
    public var x: Double
    public var y: Double
    public var width: Double
    public var height: Double

    public init(x: Double, y: Double, width: Double, height: Double) {
        self.x = x
        self.y = y
        self.width = width
        self.height = height
    }

    public var center: (x: Double, y: Double) { (x + width / 2, y + height / 2) }
}

/// The app whose window covers a target point or window, and whether that window floats. Never its title: the covering
/// window is always another app's, and its title is whatever that app shows (a private page, a mail subject, a code).
public struct OcclusionInfo: Sendable, Equatable {
    public var pid: Int32
    public var windowId: UInt32
    public var appName: String
    public var bundleId: String?
    public var layer: Int
    public var isOverlay: Bool

    public var json: JSON {
        var o = JSONObject()
        o.set("pid", .int(Int(pid)))
        o.set("windowId", .int(Int(windowId)))
        o.set("app", .string(appName))
        o.setIfPresent("bundleId", bundleId)
        o.set("layer", .int(layer))
        o.set("isOverlay", .bool(isOverlay))
        return o.json
    }
}

/// Structured diagnosis of a target app/window and any covering app/window when a CUA or foreground step fails.
public struct TargetWindowDiagnosis: Sendable, Equatable {
    public var appName: String
    public var bundleId: String?
    public var pid: Int32
    public var windowId: UInt32?
    public var windowTitle: String?
    public var onScreen: Bool
    public var minimized: Bool
    public var hidden: Bool
    public var frontmost: Bool
    public var coveredBy: OcclusionInfo?

    public var json: JSON {
        var t = JSONObject()
        t.set("app", .string(appName))
        t.setIfPresent("bundleId", bundleId)
        t.set("pid", .int(Int(pid)))
        if let windowId { t.set("windowId", .int(Int(windowId))) }
        t.setIfPresent("windowTitle", windowTitle)
        t.set("onScreen", .bool(onScreen))
        t.set("minimized", .bool(minimized))
        t.set("hidden", .bool(hidden))
        t.set("frontmost", .bool(frontmost))
        var o = JSONObject()
        o.set("target", t.json)
        if let coveredBy { o.set("coveredBy", coveredBy.json) }
        return o.json
    }

    public var summaryText: String {
        var parts: [String] = []
        if let c = coveredBy {
            parts.append("covered by \(c.appName)")
        }
        var states: [String] = []
        if minimized { states.append("minimized") }
        if hidden { states.append("hidden") }
        if !onScreen { states.append("off-screen") }
        if !frontmost { states.append("not frontmost") }
        if !states.isEmpty {
            parts.append("target \(appName) is \(states.joined(separator: ", "))")
        }
        return parts.joined(separator: "; ")
    }
}

/// Pure window-occlusion and privacy-safe diagnostic helpers.
public enum WindowDiagnostics {
    /// Apps whose window titles may hold personal messages, emails, notifications or vault names: left out of the target
    /// window's diagnosis too (a covering window never carries its title).
    public static let privateTitleBundleIds: Set<String> = [
        "com.apple.mobilesms",
        "com.apple.mail",
        "com.apple.notificationcenterui",
        "net.whatsapp.whatsapp",
        "desktop.whatsapp",
        "ru.keepcoder.telegram",
        "org.telegram.desktop",
        "com.tdesktop.telegram",
        "org.mozilla.thunderbird",
        "com.microsoft.outlook",
        "com.apple.facetime",
    ]

    public static func isPrivateTitleApp(bundleId: String?, deny: DenyList, windowTitle: String? = nil) -> Bool {
        if deny.isDenied(bundleId) { return true }
        if ProtectedPanes.isSettings(bundleId), ProtectedPanes.isProtected(windowTitle: windowTitle) { return true }
        guard let b = bundleId?.lowercased() else { return false }
        return privateTitleBundleIds.contains(b)
    }

    private static func safeTitle(
        _ rawTitle: String?,
        bundleId: String?,
        windowId: UInt32?,
        deny: DenyList,
        privateWindowIds: Set<UInt32>
    ) -> String? {
        let trimmed = rawTitle?.trimmingCharacters(in: .whitespacesAndNewlines)
        if (windowId.map { privateWindowIds.contains($0) } == true)
            || isPrivateTitleApp(bundleId: bundleId, deny: deny, windowTitle: trimmed)
        {
            return nil
        }
        guard let t = trimmed, !t.isEmpty else { return nil }
        return t.count > 100 ? String(t.prefix(100)) + "…" : t
    }

    /// Why a point, or a window at its middle, was out of reach. `hit`: the window a click at a place would go to, as
    /// the window server says it (Windows.reached): the frames alone take a clear window over the display for a cover.
    public static func diagnose(
        windows: [WindowSnapshot],
        targetPid: Int32,
        targetAppName: String,
        targetBundleId: String?,
        targetWindowId: UInt32?,
        targetWindowBounds: PointRect?,
        targetWindowTitle: String?,
        targetMinimized: Bool,
        targetHidden: Bool,
        frontmostPid: Int32?,
        point: (x: Double, y: Double)?,
        hit: (Double, Double) -> UInt32?,
        deny: DenyList,
        privateWindowIds: Set<UInt32> = []
    ) -> TargetWindowDiagnosis {
        let onScreenWindows = windows.filter { $0.alpha > 0.01 && $0.width > 1 && $0.height > 1 }
        let targetIndex = targetWindowId.flatMap { wid in onScreenWindows.firstIndex { $0.id == wid && $0.pid == targetPid } }
            ?? onScreenWindows.firstIndex { $0.pid == targetPid && $0.layer == 0 }
        let onScreen = targetIndex != nil
        let resolvedBounds = targetWindowBounds ?? targetIndex.map { onScreenWindows[$0].rect }

        let covering = (point ?? (onScreen ? resolvedBounds?.center : nil))
            .flatMap { hit($0.x, $0.y) }
            .flatMap { id in onScreenWindows.first { $0.id == id && $0.pid != targetPid } }

        let coveredBy: OcclusionInfo? = covering.map { w in
            let name = w.appName?.trimmingCharacters(in: .whitespacesAndNewlines)
            return OcclusionInfo(
                pid: w.pid,
                windowId: w.id,
                appName: (name?.isEmpty == false ? name! : (w.bundleId ?? "pid \(w.pid)")),
                bundleId: w.bundleId,
                layer: w.layer,
                isOverlay: w.layer != 0 || !w.isRegular
            )
        }

        let resolvedTargetWindowId = targetWindowId
            ?? targetIndex.map { onScreenWindows[$0].id }
            ?? resolvedBounds.flatMap { bounds in
                windows.first {
                    $0.pid == targetPid
                        && abs($0.x - bounds.x) < 2
                        && abs($0.y - bounds.y) < 2
                        && abs($0.width - bounds.width) < 2
                        && abs($0.height - bounds.height) < 2
                }?.id
            }

        let targetSafeTitle = safeTitle(
            targetWindowTitle,
            bundleId: targetBundleId,
            windowId: resolvedTargetWindowId,
            deny: deny,
            privateWindowIds: privateWindowIds
        )

        return TargetWindowDiagnosis(
            appName: targetAppName,
            bundleId: targetBundleId,
            pid: targetPid,
            windowId: resolvedTargetWindowId,
            windowTitle: targetSafeTitle,
            onScreen: onScreen,
            minimized: targetMinimized,
            hidden: targetHidden,
            frontmost: frontmostPid == targetPid,
            coveredBy: coveredBy
        )
    }
}
