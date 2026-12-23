import AppKit
import ApplicationServices
import MacCtlCore

@MainActor
enum Commands {
    static let version = "2.0.0"

    static let specs: [String: CommandSpec] = {
        var s: [String: CommandSpec] = [
            "help": CommandSpec(),
            "version": CommandSpec(),
            "permissions": CommandSpec(flags: ["prompt", "screen"]),
            "calendar": CommandSpec(options: ["payload"]),
            "apps": CommandSpec(flags: ["all"]),
            "quit": CommandSpec(options: ["app", "wait", "pid", "launched"], flags: ["force", "tidy"]),
            "screenshot": CommandSpec(options: ["out", "app", "max-width", "display"]),
            "windows": CommandSpec(options: ["app"]),
        ]
        for (k, v) in s { s[k] = CommandSpec(options: v.options.union(["timeout"]), flags: v.flags) }
        return s
    }()

    static func run(_ a: ParsedArgs) async throws -> JSON {
        switch a.command {
        case "help": return usage()
        case "version": return ["version": .string(version)]
        case "permissions": return permissions(a)
        case "calendar": return try await FaroCalendar.run(a)
        case "apps": return apps(a)
        case "quit": return try quit(a)
        case "screenshot": return try await screenshot(a)
        case "windows": return try windows(a)
        default: throw MacCtlError(ErrorCode.usage, "unknown command '\(a.command)'")
        }
    }

    // MARK: - Read-only

    static func permissions(_ a: ParsedArgs) -> JSON {
        // `--prompt --screen`: only the Screen Recording list (the app asks for each list when she opens it).
        if a.flag("prompt") { Perm.prompt(screenOnly: a.flag("screen")) }
        return .object(Perm.report())
    }

    static func apps(_ a: ParsedArgs) -> JSON {
        let running = Apps.running().filter { a.flag("all") || $0.activationPolicy == .regular }
        let recs = Apps.records(running)
        let items: [JSON] = recs.map {
            ["name": .string($0.name), "bundleId": .from($0.bundleId), "pid": .int(Int($0.pid)), "active": .bool($0.active)]
        }
        return ["apps": .array(items)]
    }

    static func windows(_ a: ParsedArgs) throws -> JSON {
        let app = try a.string("app").map { try Apps.resolve($0) }
        return try Windows.list(app: app)
    }

    static func screenshot(_ a: ParsedArgs) async throws -> JSON {
        let out = try a.requireNonEmpty("out")
        let maxWidth = try a.int("max-width") ?? 1440
        guard maxWidth >= 0 else { throw MacCtlError(ErrorCode.invalidArgument, "--max-width must be >= 0 (0 = full resolution)") }
        try Perm.requireScreenRecording()
        let app = try a.string("app").map { try Apps.resolve($0) }
        // Denied apps (password managers, Keychain, Faro itself) are never captured; on a full-display
        // capture their windows are left out (see Screenshot.screen).
        if let app { try Safety.check(app, action: "capture") }
        // A browser's window can be showing a password manager's page, and only the server can tell, by its address
        // (shared/vault-hosts.ts). So the addresses of the pages in the picture go back with it; and where they
        // cannot be read (no Accessibility) a browser is not pictured at all: its window alone is refused, and it
        // is left out of a picture of the screen.
        try PrivateInput.shared.requirePublicCapture(pid: app?.processIdentifier)
        var pages: [AXUIElement] = []
        var unread: [pid_t] = []
        for browser in app.map({ [$0] }) ?? Apps.running() where WebPage.isBrowser(browser.bundleIdentifier) {
            guard Perm.accessibility, let c = try? await Engine.context(String(browser.processIdentifier), action: "capture", launch: false),
                  let windows = try? Engine.windows(c) else {
                if app != nil {
                    throw MacCtlError(ErrorCode.privateCapture, "Without reading \(Apps.name(browser)) through accessibility Faro cannot tell which page its window shows; no picture of a browser then")
                }
                unread.append(browser.processIdentifier)
                continue
            }
            for window in windows where AXH.bool(AXH.get(window, kAXMinimizedAttribute)) != true { pages += Pages.top(of: window) }
        }
        var shot: JSONObject
        if let app {
            guard let front = Windows.frontWindow(pid: app.processIdentifier) else {
                throw MacCtlError(ErrorCode.noWindow, "\(Apps.name(app)) has no visible window on screen (it may be minimized, hidden, or on another Space)")
            }
            shot = JSONObject(try await Screenshot.window(front, out: out, maxWidth: maxWidth))
            shot.set("app", Apps.info(app))
        } else {
            shot = JSONObject(try await Screenshot.screen(out: out, maxWidth: maxWidth, displayIndex: try a.int("display"), hiding: unread))
        }
        let places = Pages.places(pages)
        if !places.isEmpty { shot.set("pages", .array(places.map { .string($0) })) }
        return shot.json
    }

    // MARK: - App lifecycle

    static func quit(_ a: ParsedArgs) throws -> JSON {
        let app = try Apps.resolve(try a.requireNonEmpty("app"), allowPrefix: false)
        try Safety.check(app, action: "quit")
        let wait = try a.double("wait") ?? 5
        let pid = app.processIdentifier
        let force = a.flag("force")
        // --tidy: Faro puts away an app it opened itself. Only the process it started (--pid and --launched, as
        // `launched` gave them: she may have quit the app and opened it again), never the app in front (she is using
        // it now) nor one she brought in front herself since; and one that does not quit by itself (it asks about
        // unsaved changes) is hidden instead of being left in the way.
        let tidy = a.flag("tidy")
        let running = Apps.process(app)
        let opened = try a.int("pid").map { Tidy.Process(pid: Int32($0), launched: try a.double("launched")) }
        if tidy, let why = Tidy.kept(running: running, opened: opened, frontmost: Apps.isFrontmost(pid), hers: Front.byHer(running)) {
            var o = JSONObject(Apps.info(app))
            o.set("ok", true)
            o.set("terminated", false)
            o.set("kept", true)
            o.set("why", .string(why))
            return o.json
        }
        _ = force ? app.forceTerminate() : app.terminate()
        let gone = Apps.wait(timeout: max(0, wait)) { app.isTerminated || !Apps.isAlive(pid) }
        var o = JSONObject(Apps.info(app))
        o.set("ok", true)
        o.set("terminated", .bool(gone))
        if !gone, tidy {
            o.set("hidden", .bool(app.hide()))
        } else if !gone {
            o.set("warning", .string("app is still running after \(JSON.format(wait))s (it may be asking to save changes); use --force"))
        }
        return o.json
    }

    // MARK: - Help

    static func usage() -> JSON {
        let lines = [
            "macctl <command> [--option value] — prints one JSON object; errors: {\"error\",\"code\"} + exit 1",
            "permissions [--prompt]",
            "apps [--all]",
            "quit --app <...> [--force] [--tidy [--pid <n> --launched <seconds>]] [--wait 5]",
            "screenshot --out <file.png> [--app <...>] [--max-width 1440] [--display <index>]",
            "windows [--app <...>]",
            "serve   resident engine: JSON lines on stdin/stdout (state, act, open, session, handoff, cancel; see Serve.swift)",
            "All commands accept --timeout <seconds> (default 30). Env: MACCTL_DENY=bundle.id,other.* (added to the built-in list), MACCTL_ALLOW_RUNNERS=1 (terminals and script editors usable), MACCTL_SECURE_TYPING=1 (steps marked secret may type into password fields), MACCTL_LOCK_POLICY=background|stop",
        ]
        return ["version": .string(version), "usage": .array(lines.map { .string($0) })]
    }
}

// MARK: - Menu walking

enum MenuWalker {
    static func title(_ el: AXUIElement) -> String? { AXH.string(AXH.get(el, kAXTitleAttribute)) }

    /// Presses the menu item at `path`, and says it as the app has it.
    static func run(appEl: AXUIElement, appName: String, path: [String], openMenus: Bool) throws -> String {
        let (bv, berr) = AXH.copy(appEl, kAXMenuBarAttribute)
        try AXH.checkResponsive(berr, app: appName)
        guard let bar = AXH.element(bv) else {
            throw MacCtlError(ErrorCode.menuNotFound, "\(appName) has no accessible menu bar")
        }
        var container = bar
        var trail: [String] = []
        var opened: AXUIElement?

        func cancelOpenMenus() {
            guard opened != nil else { return }
            Input.pressKeyCode(53)  // Escape
            Input.pause(30)
            Input.pressKeyCode(53)
        }

        for (level, query) in path.enumerated() {
            let items = AXH.children(container)
            let titles = items.map(title)
            guard let idx = MenuPath.match(query, in: titles) else {
                cancelOpenMenus()
                let where_ = trail.isEmpty ? "the menu bar" : "'" + trail.joined(separator: ">") + "'"
                let avail = titles.compactMap { TextUtil.nonEmpty($0) }.joined(separator: ", ")
                throw MacCtlError(ErrorCode.menuNotFound, "'\(query)' not found in \(where_) of \(appName). Available: \(avail.isEmpty ? "(none)" : avail)")
            }
            let item = items[idx]
            trail.append(titles[idx] ?? query)

            if level == path.count - 1 {
                if AXH.bool(AXH.get(item, kAXEnabledAttribute)) == false {
                    cancelOpenMenus()
                    throw MacCtlError(ErrorCode.menuItemDisabled, "menu item '\(trail.joined(separator: ">"))' is disabled")
                }
                let err = AXH.perform(item, kAXPressAction)
                guard err == .success || err == .cannotComplete else {
                    cancelOpenMenus()
                    throw MacCtlError(ErrorCode.actionFailed, "pressing '\(trail.joined(separator: ">"))' failed: \(AXH.describe(err))")
                }
                return trail.joined(separator: ">")
            }

            func submenu() -> AXUIElement? { AXH.children(item).first { AXH.string(AXH.get($0, kAXRoleAttribute)) == "AXMenu" } }
            if openMenus {
                AXH.perform(item, kAXPressAction)
                if opened == nil { opened = item }
                // It fills its menu as it opens.
                Apps.wait(timeout: 0.6, interval: 0.03) { submenu().map { MenuPath.match(path[level + 1], in: AXH.children($0).map(title)) != nil } == true }
            }
            guard let sub = submenu() else {
                cancelOpenMenus()
                throw MacCtlError(ErrorCode.menuNotFound, "'\(trail.joined(separator: ">"))' has no submenu")
            }
            container = sub
        }
        throw MacCtlError(ErrorCode.menuNotFound, "empty menu path")
    }
}
