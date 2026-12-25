import AppKit
import ApplicationServices
import CoreGraphics
import MacCtlCore

struct CGWindowInfo {
    var id: CGWindowID
    var pid: pid_t
    var owner: String?
    var title: String?
    var bounds: CGRect
    var layer: Int
    var alpha: Double
    /// On a Space she is looking at, covered or not.
    var onScreen: Bool

    var shows: Bool { alpha > 0.01 && bounds.width > 1 && bounds.height > 1 }
    /// Something to act in: a normal window or, over them, a floating panel or a dialog. Not a menu, nor what an app
    /// lays over the whole screen.
    var holdsContent: Bool { shows && (0...Int(CGWindowLevelForKey(.modalPanelWindow))).contains(layer) }
    /// The only ones the driver aims at.
    var ordinary: Bool { layer == 0 }
}

/// Window listing via CGWindowList (works without any permission; titles need Screen Recording).
enum Windows {
    static func onScreen(pid: pid_t? = nil) -> [CGWindowInfo] {
        list(options: [.optionOnScreenOnly, .excludeDesktopElements], pid: pid)
    }
    /// On any Space, minimized ones too.
    static func all(pid: pid_t? = nil) -> [CGWindowInfo] { list(options: [.optionAll, .excludeDesktopElements], pid: pid) }
    private static func list(options: CGWindowListOption, pid owner: pid_t? = nil) -> [CGWindowInfo] {
        // Keep the native dictionaries. Reject other processes before bridging their titles and geometry.
        guard let list = CGWindowListCopyWindowInfo(options, kCGNullWindowID)
            as? [NSDictionary]
        else { return [] }
        return list.compactMap { w in
            guard let pid = w[kCGWindowOwnerPID as String] as? NSNumber,
                  owner == nil || owner == pid.int32Value,
                  let num = w[kCGWindowNumber as String] as? NSNumber,
                  let b = w[kCGWindowBounds as String] as? NSDictionary,
                  let rect = CGRect(dictionaryRepresentation: b as CFDictionary)
            else { return nil }
            return CGWindowInfo(
                id: CGWindowID(num.uint32Value), pid: pid_t(pid.int32Value),
                owner: w[kCGWindowOwnerName as String] as? String,
                title: w[kCGWindowName as String] as? String,
                bounds: rect,
                layer: (w[kCGWindowLayer as String] as? NSNumber)?.intValue ?? 0,
                alpha: (w[kCGWindowAlpha as String] as? NSNumber)?.doubleValue ?? 1,
                onScreen: (w[kCGWindowIsOnscreen as String] as? NSNumber)?.boolValue ?? false)
        }
    }

    /// Snapshot list of visible windows in front-to-back order for pure occlusion diagnostics.
    static func snapshots() -> [WindowSnapshot] {
        onScreen().map { w in
            let app = NSRunningApplication(processIdentifier: w.pid)
            return WindowSnapshot(
                id: w.id,
                pid: w.pid,
                appName: app.map(Apps.name) ?? w.owner,
                bundleId: app?.bundleIdentifier,
                title: w.title,
                x: Double(w.bounds.origin.x),
                y: Double(w.bounds.origin.y),
                width: Double(w.bounds.size.width),
                height: Double(w.bounds.size.height),
                layer: w.layer,
                alpha: w.alpha,
                isRegular: app?.activationPolicy == .regular
            )
        }
    }

    /// The window a click at the point would go to, as the window server says it. The list of windows cannot tell:
    /// what lets a click through is in it like the rest, and Notification Center (while a banner is up) and the Dock
    /// lay a clear window over the whole display. Faro's own cursor, light and panel step aside. Any thread may ask.
    static func reached(at p: CGPoint) -> CGWindowID? {
        let own = Overlay.ownWindowIds()
        let at = NSPoint(x: p.x, y: CGDisplayBounds(CGMainDisplayID()).height - p.y)
        var id = 0
        for _ in 0...own.count {
            id = NSWindow.windowNumber(at: at, belowWindowWithWindowNumber: id)
            guard let window = CGWindowID(exactly: id), window > 0 else { return nil }
            if !own.contains(window) { return window }
        }
        return nil
    }

    /// That window; nil over none of an app's (the desktop).
    static func top(at p: CGPoint) -> CGWindowInfo? {
        reached(at: p).flatMap { id in onScreen().first { $0.id == id } }
    }

    /// Privacy-safe diagnosis of target window state and any covering window/app at `point` or over the target window.
    static func diagnose(
        targetPid: pid_t,
        targetWindow: CGWindowID? = nil,
        targetEl: AXUIElement? = nil,
        point: CGPoint? = nil
    ) -> TargetWindowDiagnosis {
        let app = NSRunningApplication(processIdentifier: targetPid)
        let appName = app.map(Apps.name) ?? "pid \(targetPid)"
        let bundleId = app?.bundleIdentifier
        let hidden = app?.isHidden ?? false
        var minimized = false
        var winTitle: String?
        var bounds: PointRect?
        if AXIsProcessTrusted() {
            let win = targetEl ?? {
                let appEl = AXH.appElement(targetPid)
                return AXH.element(AXH.get(appEl, kAXFocusedWindowAttribute)) ?? AXH.element(AXH.get(appEl, kAXMainWindowAttribute))
            }()
            if let win {
                minimized = AXH.bool(AXH.get(win, kAXMinimizedAttribute)) ?? false
                winTitle = AXH.string(AXH.get(win, kAXTitleAttribute))
                if let fr = AXH.frame(win) {
                    bounds = PointRect(x: Double(fr.origin.x), y: Double(fr.origin.y), width: Double(fr.size.width), height: Double(fr.size.height))
                }
            }
        }
        let snaps = snapshots()
        if winTitle == nil, let wid = targetWindow {
            winTitle = snaps.first { $0.id == wid && $0.pid == targetPid }?.title
        }
        return WindowDiagnostics.diagnose(
            windows: snaps,
            targetPid: targetPid,
            targetAppName: appName,
            targetBundleId: bundleId,
            targetWindowId: targetWindow,
            targetWindowBounds: bounds,
            targetWindowTitle: winTitle,
            targetMinimized: minimized,
            targetHidden: hidden,
            frontmostPid: Apps.frontmost()?.processIdentifier,
            point: point.map { (Double($0.x), Double($0.y)) },
            hit: { reached(at: CGPoint(x: $0, y: $1)) },
            deny: Safety.deny,
            privateWindowIds: PrivateInput.shared.protectedWindowIds()
        )
    }

    /// The app's frontmost normal (layer 0) on-screen window.
    static func frontWindow(pid: pid_t) -> CGWindowInfo? {
        onScreen(pid: pid).first { $0.layer == 0 && $0.shows }
    }

    static func frameJSON(_ r: CGRect) -> JSON {
        Frame(x: Double(r.origin.x), y: Double(r.origin.y), w: Double(r.width), h: Double(r.height)).json
    }

    static func list(app: NSRunningApplication?) throws -> JSON {
        var out = JSONObject()
        if let app {
            out.set("app", Apps.info(app))
            if Perm.accessibility {
                AXH.setGlobalTimeout()
                let appEl = AXH.appElement(app.processIdentifier)
                let (v, err) = AXH.copy(appEl, kAXWindowsAttribute)
                try AXH.checkResponsive(err, app: Apps.name(app))
                let focused = AXH.element(AXH.get(appEl, kAXFocusedWindowAttribute))
                var items: [JSON] = []
                for (i, w) in AXH.elements(v).enumerated() {
                    let (vals, _) = AXH.multi(w, ["AXTitle", "AXSubrole", "AXPosition", "AXSize", "AXMinimized", "AXMain"])
                    var o = JSONObject()
                    o.set("ref", .string("w\(i)"))
                    o.set("title", .from(AXH.string(vals[0])))
                    o.setIfPresent("subrole", AXH.string(vals[1]))
                    if let p = AXH.point(vals[2]), let s = AXH.size(vals[3]) {
                        o.set("frame", frameJSON(CGRect(origin: p, size: s)))
                    }
                    o.set("minimized", .bool(AXH.bool(vals[4]) ?? false))
                    o.set("main", .bool(AXH.bool(vals[5]) ?? false))
                    o.set("focused", .bool(focused.map { CFEqual($0, w) } ?? false))
                    items.append(o.json)
                }
                out.set("source", "ax")
                out.set("windows", .array(items))
                return out.json
            }
            let items = onScreen().filter { $0.pid == app.processIdentifier && $0.layer == 0 }.map(cgJSON)
            out.set("source", "cg")
            out.set("windows", .array(items))
            return out.json
        }
        let items = onScreen().filter { $0.layer == 0 && $0.alpha > 0.01 }.map(cgJSON)
        out.set("source", "cg")
        out.set("windows", .array(items))
        return out.json
    }

    static func cgJSON(_ w: CGWindowInfo) -> JSON {
        let app = NSRunningApplication(processIdentifier: w.pid)
        var o = JSONObject()
        o.set("windowId", .int(Int(w.id)))
        o.set("app", .from(app.map(Apps.name) ?? w.owner))
        o.set("bundleId", .from(app?.bundleIdentifier))
        o.set("pid", .int(Int(w.pid)))
        o.set("title", .from(w.title))
        o.set("frame", frameJSON(w.bounds))
        return o.json
    }
}
