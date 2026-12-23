import AppKit
import ApplicationServices
import MacCtlCore

/*
 * The resident computer-use engine (`macctl serve`). Like Codex's: the agent reads an app's state (an
 * accessibility outline where every element has a number, plus a screenshot when asked) and acts on those numbers.
 * Every step takes the least intrusive route that works:
 *
 *   ax          an accessibility action or attribute (press, set value, insert text, select, scroll bar): no event,
 *               no focus change, works with the app in the background;
 *   pid         events posted to the app's process only: the app stays behind, the person's pointer stays put;
 *   foreground  the app comes forward for a moment and the previous one returns; only when the step asks for it or
 *               the person has not touched the Mac for a while, and never while the screen is locked.
 *
 * Element numbers are stable for the life of the engine (the same button keeps its number across reads), and each
 * comes with a mark of what the element said (ControlMark): the step that uses the number brings the mark back.
 */

/// An AXUIElement usable as a dictionary key (CFEqual/CFHash identify the same remote element).
struct ElementKey: Hashable {
    let el: AXUIElement
    static func == (a: ElementKey, b: ElementKey) -> Bool { CFEqual(a.el, b.el) }
    func hash(into h: inout Hasher) { h.combine(CFHash(el)) }
}

@MainActor
final class Registry {
    static var all: [pid_t: Registry] = [:]

    static func of(_ pid: pid_t) -> Registry {
        if let r = all[pid] { return r }
        all = all.filter { Apps.isAlive($0.key) }
        let r = Registry()
        all[pid] = r
        return r
    }

    private var ids: [ElementKey: Int] = [:]
    private var els: [Int: AXUIElement] = [:]
    private var next = 1
    /// The last window read and how it was, whoever asked: whether a step changed anything in it.
    var seen: (window: String, lines: [StateLine])?
    /// What the app is made with, read once from its bundle.
    var make: AppMake?
    /// Asked for its pages, it showed none in time: it is not waited for again.
    var pageless = false
    /// Cached menu shortcuts (key equivalents → menu item).
    var shortcuts: (at: Date, items: [(char: String, mods: Int, el: AXUIElement)])?

    func id(_ el: AXUIElement) -> Int {
        let k = ElementKey(el: el)
        if let i = ids[k] { return i }
        if els.count > 40_000 {
            // Numbers keep growing, so an old number never points at a new element.
            ids.removeAll()
            els.removeAll()
            seen = nil
        }
        let i = next
        next += 1
        ids[k] = i
        els[i] = el
        return i
    }

    func element(_ id: Int) -> AXUIElement? { els[id] }
}

@MainActor
enum Engine {
    static var lockPolicy: LockPolicy = .background

    struct Ctx {
        var app: NSRunningApplication
        var appEl: AXUIElement
        var name: String
        var reg: Registry
        /// This call found the app closed and started it: said in what it returns, so the server can put it away after.
        var launched = false
        var pid: pid_t { app.processIdentifier }

        @MainActor var make: AppMake {
            if let known = reg.make { return known }
            let bundle = app.bundleURL.flatMap(Bundle.init(url:))
            let frameworks = bundle?.privateFrameworksURL.flatMap { try? FileManager.default.contentsOfDirectory(atPath: $0.path) } ?? []
            // An iPad app as it comes keeps its own Info.plist beside its executable, inside another bundle.
            let beside = app.executableURL.map { $0.deletingLastPathComponent().appendingPathComponent("Info.plist") }
            let info = bundle?.infoDictionary.flatMap { $0.isEmpty ? nil : $0 } ?? beside.flatMap { NSDictionary(contentsOf: $0) as? [String: Any] } ?? [:]
            let make = AppMake.of(bundleId: app.bundleIdentifier, info: info, frameworks: frameworks)
            reg.make = make
            return make
        }
    }

    // MARK: Apps

    /// The app to read or operate. Not running: launched in the background (it does not come to the front).
    static func context(_ query: String?, action: String, launch: Bool = true) async throws -> Ctx {
        try Perm.requireAccessibility()
        let app: NSRunningApplication
        var launched = false
        if let q = query?.trimmingCharacters(in: .whitespacesAndNewlines), !q.isEmpty {
            if let running = Apps.find(q) {
                app = running
            } else {
                guard launch else { throw MacCtlError(ErrorCode.appNotFound, "no running app matches '\(q)'") }
                app = try await launchBackground(q)
                launched = true
            }
        } else {
            app = try Apps.resolve(nil)
        }
        return try context(for: app, action: action, launched: launched)
    }

    // A foreground probe already resolved the exact NSRunningApplication.
    // Never launch or reselect a namesake process between reading its PID and checking its window.
    private static func context(for app: NSRunningApplication, action: String, launched: Bool = false) throws -> Ctx {
        guard !app.isTerminated else { throw MacCtlError(ErrorCode.appNotFound, "the app closed") }
        try Safety.check(app, action: action)
        if action != "live", PrivateInput.shared.quarantined(app.processIdentifier) {
            throw MacCtlError(ErrorCode.privateWindow, "This window contains private input from before a restart. Your person can use it in the live view; close that window before the agent reads it again.")
        }
        let name = Apps.name(app)
        let appEl = AXH.appElement(app.processIdentifier)
        let c = Ctx(app: app, appEl: appEl, name: name, reg: Registry.of(app.processIdentifier), launched: launched)
        if try AXH.askForPages(appEl, appName: name, chromium: WebPage.isChromium(app.bundleIdentifier)), !c.reg.pageless {
            c.reg.pageless = !Apps.wait(timeout: 0.5, interval: 0.03) {
                guard let win = (try? targetWindow(c, index: nil))?.el else { return true }
                return Pages.top(of: win).contains { !AXH.children($0).isEmpty }
            }
        }
        return c
    }

    /// Launches an installed app (a real bundle in the Applications folders, not on the deny list) through
    /// LaunchServices from this process, in the background unless `activates`, and waits until it is up with a window.
    static func launchBackground(_ q: String, activates: Bool = false) async throws -> NSRunningApplication {
        guard let url = Apps.findInstalled(q) else {
            throw MacCtlError(ErrorCode.appNotFound, "no installed app matches '\(q)' (try the exact app name or bundle id)")
        }
        try Safety.checkInstalled(url, action: "open")
        let cfg = NSWorkspace.OpenConfiguration()
        // Without Faro's own variables (LaunchEnv).
        cfg.environment = LaunchEnv.forApp(ProcessInfo.processInfo.environment)
        cfg.activates = activates
        cfg.addsToRecentItems = false
        let app: NSRunningApplication
        do {
            app = try await NSWorkspace.shared.openApplication(at: url, configuration: cfg)
        } catch {
            throw MacCtlError(ErrorCode.launchFailed, "failed to launch \(url.lastPathComponent): \(error.localizedDescription)")
        }
        let pid = app.processIdentifier
        Apps.wait(timeout: 12) { Apps.isFinishedLaunching(pid) }
        if Perm.accessibility {
            let el = AXH.appElement(pid)
            Apps.wait(timeout: 4) { !AXH.elements(AXH.get(el, kAXWindowsAttribute)).isEmpty }
        } else {
            // Without Accessibility the window list of the window server says when the first window is up.
            Apps.wait(timeout: 4, interval: 0.1) { Windows.onScreen(pid: pid).contains { $0.layer == 0 } }
        }
        return app
    }

    /// Opens an app, or brings it forward (`activate`). Only LaunchServices and NSRunningApplication, from this
    /// process: no Accessibility needed (reading and operating an app need it; opening one never did). The rules
    /// stay: an installed bundle in the Applications folders, never one on the deny list, nothing while the person
    /// holds the Mac or after her Esc, and coming forward only when the screen is unlocked.
    static func open(_ a: Req) async throws -> JSON {
        let q = try a.requireString("app").trimmingCharacters(in: .whitespacesAndNewlines)
        try Session.checkCanAct(a.string("session"))
        // Forward only when the screen is unlocked (nothing comes over the lock screen): locked, it opens behind.
        let activate = a.bool("activate") == true && routeAllowed(.foreground, explicit: true)
        var launched = false
        let app: NSRunningApplication
        if let running = Apps.find(q, allowPrefix: false) {
            app = running
        } else if Apps.findInstalled(q) != nil {
            app = try await launchBackground(q, activates: activate)
            launched = true
        } else if let running = Apps.find(q) {
            app = running
        } else {
            throw MacCtlError(ErrorCode.appNotFound, "no installed app matches '\(q)' (try the exact app name or bundle id)")
        }
        try Safety.check(app, action: "open")
        var o = JSONObject(Apps.info(app))
        o.set("ok", true)
        o.set("launched", .bool(launched))
        if launched { o.set("launchedAt", .from(Apps.process(app).launched)) }
        if activate {
            o.set("active", .bool(Apps.isFrontmost(app.processIdentifier) ? true : await Apps.activate(app)))
        } else if a.bool("activate") == true {
            o.set("active", false)
        }
        if Guard.locked { o.set("locked", true) }
        o.set("windows", .int(Windows.onScreen(pid: app.processIdentifier).filter { $0.layer == 0 }.count))
        o.set("accessibility", .bool(Perm.accessibility))
        return o.json
    }

    // MARK: Windows

    static func windows(_ c: Ctx) throws -> [AXUIElement] {
        // A locked session can return the application itself as an AX window, producing a recursive
        // phantom tree. It is not a usable window and must not be advertised as one.
        try Guard.requireInteractiveSession()
        let (wv, err) = AXH.copy(c.appEl, kAXWindowsAttribute)
        try AXH.checkResponsive(err, app: c.name)
        return AXH.elements(wv)
    }

    /// The window to show: the one asked for, else the focused one, else the main one, else the first.
    static func targetWindow(_ c: Ctx, index: Int?) throws -> (el: AXUIElement, index: Int)? {
        let wins = try windows(c)
        if let index {
            guard index >= 0, index < wins.count else {
                throw MacCtlError(ErrorCode.refNotFound, "window \(index): \(c.name) has \(wins.count) window(s)")
            }
            return (wins[index], index)
        }
        if let f = keyWindow(c) ?? AXH.element(AXH.get(c.appEl, kAXMainWindowAttribute)), let i = wins.firstIndex(where: { CFEqual($0, f) }) {
            return (wins[i], i)
        }
        return wins.first.map { ($0, 0) }
    }

    /// The window an element is in as the app lists them: for a sheet, and what is in it, the one the sheet is on.
    private static func whole(_ el: AXUIElement) -> AXUIElement { AXH.element(AXH.get(el, kAXWindowAttribute)) ?? el }

    /// The app's window that has the keyboard.
    static func keyWindow(_ c: Ctx) -> AXUIElement? { AXH.element(AXH.get(c.appEl, kAXFocusedWindowAttribute)).map(whole) }

    /// The window of the app that the window server calls `id`.
    private static func window(_ c: Ctx, id: CGWindowID?) -> AXUIElement? {
        guard let id else { return nil }
        return (try? windows(c))?.first { surface(c, of: $0)?.id == id }
    }

    /// Where a step worked: the window of its control or its point (nil: the keyboard and the menus go to the app's
    /// own), and the one that had the keyboard before it.
    struct Worked { var window: AXUIElement?, keyboard: AXUIElement? }

    /// Looked at before the step: a control may be gone once it is pressed.
    static func works(_ c: Ctx, _ step: Req) -> Worked {
        var own = step.int("element").flatMap(c.reg.element).map(whole)
        if own == nil, let p = step.point() ?? step.point("from_x", "from_y") {
            own = window(c, id: ((try? pictured(c, step)) ?? window(c, at: p))?.id)
        }
        return Worked(window: own, keyboard: keyWindow(c))
    }

    /// The companion follows the foreground app, never an arbitrary fallback window of the same process.
    static func requireFront(_ c: Ctx, window: AXUIElement?) throws -> CGWindowInfo? {
        guard NSWorkspace.shared.frontmostApplication?.processIdentifier == c.pid,
              let window, let focused = AXH.element(AXH.get(c.appEl, kAXFocusedWindowAttribute)), CFEqual(window, whole(focused)) else {
            throw MacCtlError(ErrorCode.noWindow, "the active window changed; read it again")
        }
        guard let frame = AXH.frame(window) else { return nil }
        // A sheet is a surface of its own, over the window it is on.
        let sheet = CFEqual(window, focused) ? nil : AXH.frame(focused)
        let list = Windows.onScreen(pid: c.pid).filter { w in w.ordinary && w.shows && sheet.map { VisibleWindow.sameFrame(w.bounds, $0) } != true }
        return VisibleWindow.match(list, frame: frame, bounds: { $0.bounds }, title: { $0.title }) {
            AXH.titleButtonFrames(window)
        }
    }

    // MARK: State

    static func state(_ a: Req) async throws -> JSON {
        try Guard.requireInteractiveSession()
        let front = a.bool("frontOnly") == true
        // A non-activating panel can have keyboard focus without being the active application.
        let active = front ? NSWorkspace.shared.frontmostApplication : nil
        if a.bool("identityOnly") == true, !front || a.int("frontPid") == nil {
            throw MacCtlError(ErrorCode.noWindow, "a foreground PID is required for a window identity check")
        }
        if front {
            guard let active, a.int("frontPid").map({ $0 == Int(active.processIdentifier) }) ?? true else {
                throw MacCtlError(ErrorCode.noWindow, "the foreground app changed")
            }
            try Perm.requireAccessibility()
            return try await state(context(for: active, action: "read"), a).json
        }
        let c = try await context(a.string("app"), action: "read")
        await Cua.warm()
        return try await state(c, a).json
    }

    /// `after`: the reading that answers some steps, by where the last of them worked. `still`: the window reads as it
    /// did the last time it was read.
    static func state(_ c: Ctx, _ a: Req, after: Worked? = nil) async throws -> (json: JSON, still: Bool) {
        let maxNodes = min(3000, max(20, a.int("max") ?? 450))
        // How many characters of outline whoever asked can take; a search is given all that was read.
        let room = a.int("room") ?? .max, search = a.bool("search") == true
        let front = a.bool("frontOnly") == true
        // Only a standalone checkFront probe may omit the tree. A post-action
        // observation must always read the controls again before it can be reused.
        let identityOnly = after == nil && a.bool("identityOnly") == true
        let followup = after != nil && front && a.bool("panelFollowup") == true
        if identityOnly || followup {
            guard front, a.int("frontPid") == Int(c.pid), !c.app.isTerminated else {
                throw MacCtlError(ErrorCode.noWindow, "the foreground app changed")
            }
        }
        // targetWindow → windows validates the interactive session before any AX request.
        let target = try front ? targetWindow(c, index: nil) : shown(c, a, after: after)
        let initial = front ? try requireFront(c, window: target?.el) : nil
        if identityOnly || followup {
            guard let initial, initial.id != 0, !followup || a.int("frontWindowId") == Int(initial.id) else {
                throw MacCtlError(ErrorCode.noWindow, "the active window is not the requested surface")
            }
        }
        let initialTitle = front ? target.flatMap { AXH.string(AXH.get($0.el, kAXTitleAttribute)) } : nil
        let deadline = Date().addingTimeInterval(min(10, max(1, a.double("budget") ?? 6)))
        var limits = CrawlLimits(maxDepth: 16, maxVisits: max(maxNodes * 3, 300), deadline: deadline, outputLimit: search ? nil : maxNodes,
                                 search: search ? Date().addingTimeInterval(2) : nil)
        let reg = c.reg
        let idFor: (AXUIElement) -> String = { String(reg.id($0)) }
        var roots: [TreeNode] = []
        var truncated = false, away = 0
        var warnings: [String] = []

        func crawl(_ el: AXUIElement) throws {
            guard limits.maxVisits > 0 else { truncated = true; return }
            let r = try Crawler.crawl(el, limits: limits, appName: c.name, idFor: idFor)
            limits.maxVisits -= r.visited
            truncated = truncated || r.truncated
            away += r.away
            if let w = r.warning { warnings.append(w) }
            roots.append(TreePruner.prune(r.root))
        }
        if !identityOnly {
            if let t = target { try crawl(t.el) }
            // Open context menus and pop-ups hang off the application element.
            for k in AXH.children(c.appEl) where AXH.string(AXH.get(k, kAXRoleAttribute)) == "AXMenu" { try crawl(k) }
        }
        let (limited, dropped) = TreePruner.limit(roots, max: search ? .max : maxNodes, room: room)
        truncated = truncated || dropped > 0
        let lines = limited.flatMap { StateText.lines($0) }

        var o = JSONObject()
        o.set("app", Apps.info(c.app))
        if c.launched {
            o.set("launched", true)
            o.set("launchedAt", .from(Apps.process(c.app).launched))
        }
        let wins: [AXUIElement]
        do { wins = front ? [] : try windows(c) }
        catch let error as MacCtlError where error.code == ErrorCode.screenLocked { throw error }
        catch { wins = [] }
        // Menu bar, top level: numbered like everything else (press one to open it, or use the menu step).
        if !identityOnly, let bar = AXH.element(AXH.get(c.appEl, kAXMenuBarAttribute)) {
            let items = AXH.children(bar).dropFirst()  // the Apple menu is not the app's
            let names = items.compactMap { item -> String? in
                guard let t = TextUtil.nonEmpty(AXH.string(AXH.get(item, kAXTitleAttribute))) else { return nil }
                return "[\(reg.id(item))] \(t)"
            }
            if !names.isEmpty { o.set("menubar", .string(names.joined(separator: " | "))) }
        }
        let focus = AXH.element(AXH.get(c.appEl, kAXFocusedUIElementAttribute))
        if let f = focus {
            if front, let owner = AXH.element(AXH.get(f, kAXWindowAttribute)), let t = target, !CFEqual(owner, t.el) {
                throw MacCtlError(ErrorCode.captureRaced, "the keyboard focus moved to a different window")
            }
            o.set("focused", .string(StateText.line(AXH.fetch(f, ref: String(reg.id(f)), withActions: false).node)))
        }
        // In a browser, the pages this reading shows (the window's, and the one that holds the focus if it is in
        // another window): the server hides a password manager's and asks for no picture of it.
        if WebPage.isBrowser(c.app.bundleIdentifier) {
            let places = Pages.places((target.map { Pages.top(of: $0.el) } ?? []) + (focus.flatMap(Pages.around) ?? []))
            if !places.isEmpty { o.set("pages", .array(places.map { .string($0) })) }
        }

        let active = front ? try requireFront(c, window: target?.el) : nil
        if front && (initial?.id != active?.id || initial?.bounds != active?.bounds) {
            throw MacCtlError(ErrorCode.captureRaced, "the active window changed during the reading")
        }
        if let t = target {
            let title = AXH.string(AXH.get(t.el, kAXTitleAttribute))
            if front && title != initialTitle {
                throw MacCtlError(ErrorCode.captureRaced, "the active document changed during the reading")
            }
            o.set("window", .from(title))
            let frame = AXH.frame(t.el)
            if identityOnly || followup {
                guard let frame, let active, VisibleWindow.sameFrame(active.bounds, frame) else {
                    throw MacCtlError(ErrorCode.captureRaced, "the active window moved during the reading")
                }
            }
            if let fr = frame {
                o.set("frame", Windows.frameJSON(fr))
                if let own = front ? active : surface(c, of: t.el) { o.set("windowId", .int(Int(own.id))) }
            }
        }
        if !front && wins.count > 1 {
            o.set("windows", .array(wins.enumerated().map { i, w in
                ["index": .int(i), "title": .from(AXH.string(AXH.get(w, kAXTitleAttribute))), "current": .bool(target?.index == i)]
            }))
        }
        if identityOnly {
            // No tree, menu or pixels. The title, bounds, focused
            // control and browser origins above all came from this request.
            try Guard.requireInteractiveSession()
            reg.seen = nil
            return (o.json, false)
        }

        let window = target.map { String(reg.id($0.el)) } ?? "none"
        o.set("text", .string(lines.map(\.rendered).joined(separator: "\n")))
        // What each of them says, taken from all that was read inside it and not from what fits in the outline.
        var marks = JSONObject()
        let shown = Set(lines.map(\.id))
        func mark(_ n: TreeNode) {
            if shown.contains(n.ref), let m = ControlMark(ControlLook(n), in: window) { marks.set(n.ref, .string(m.written)) }
            n.children.forEach(mark)
        }
        roots.forEach(mark)
        o.set("marks", marks.json)
        o.set("nodeCount", .int(lines.count))
        if truncated { o.set("truncated", true) }
        if away > 0 { o.set("away", .int(away)) }
        if target == nil { o.set("warning", "the app has no window open (it may be in another Space, minimized, or still launching)") }
        if !warnings.isEmpty { o.set("warning", .string(warnings.joined(separator: "; "))) }
        if followup { o.set("panelFollowup", true) }
        if !followup, a.bool("screenshot") == true, !front || active != nil {
            // Private input in the app, or a window that cannot be pictured: the reading goes on as text, and says there is no picture and why.
            do { o.set("screenshot", try await Snap.window(c, target?.el, out: a.string("out"), maxWidth: a.int("maxWidth") ?? 1440, only: active, title: initialTitle)) }
            catch let error as MacCtlError where error.code == ErrorCode.privateCapture || !front && error.code == ErrorCode.noWindow { o.set("captureRefused", .string(error.code)) }
        }
        try Guard.requireInteractiveSession()
        let still = !front && reg.seen.map { $0 == (window, lines) } == true
        reg.seen = front ? nil : (window, lines)
        return (o.json, still)
    }

    /// The window to read: the one that shows what the steps before it did; the one that was read last (`windowId`) while
    /// it is open; or as targetWindow says.
    private static func shown(_ c: Ctx, _ a: Req, after: Worked?) throws -> (el: AXUIElement, index: Int)? {
        let open = try windows(c).map(ElementKey.init)
        let known = after.map {
            Batch.shows(worked: $0.window.map(ElementKey.init), keyboard: $0.keyboard.map(ElementKey.init), now: keyWindow(c).map(ElementKey.init), open: open)
        } ?? window(c, id: a.int("windowId").flatMap(CGWindowID.init(exactly:))).map(ElementKey.init)
        if let known, let i = open.firstIndex(of: known) { return (known.el, i) }
        return try targetWindow(c, index: a.int("window"))
    }

    /// What an element is (for the server's approval gate, which judges the element, not the model's words).
    /// `element` from the last state, or `x`/`y` in screen points (what a click there would hit).
    static func describe(_ a: Req) async throws -> JSON {
        try Guard.requireInteractiveSession()
        let c = try await context(a.string("app"), action: "read", launch: false)
        var o = JSONObject()
        o.set("app", Apps.info(c.app))
        if let f = focused(c) {
            let (v, _) = AXH.multi(f, [kAXRoleAttribute, kAXSubroleAttribute])
            o.set("focusedSecure", .bool(SecretText.isSecureRole(AXH.string(v[0]), subrole: AXH.string(v[1]))))
        }
        guard let steps = a.steps() else {
            o.merge(try control(c, a))
            return o.json
        }
        o.set("steps", .array(try steps.enumerated().map { i, step in
            do {
                return try control(c, step)
            } catch let e as MacCtlError {
                // One that is gone or out of reach is told by its own step; what is not as it was read, or an app that
                // does not answer, leaves the whole batch without a judgement.
                guard [ErrorCode.refChanged, ErrorCode.appNotResponding].contains(e.code) else { return .null }
                throw StepError(index: i, action: step.string("action") ?? "?", done: [], error: e)
            }
        }))
        return o.json
    }

    /// What a step is on, as it is judged and told; null when that is nothing.
    private static func control(_ c: Ctx, _ a: Req) throws -> JSON {
        try hold(c, a)
        guard let el = try target(c, a) else { return .null }
        var o = JSONObject()
        let n = AXH.fetch(el, ref: String(c.reg.id(el)), withActions: true).node
        o.set("id", .string(n.ref))
        // A guide can point to an AX element without taking a screenshot or moving the mouse.
        if let frame = AXH.frame(el) { o.set("elementFrame", Windows.frameJSON(frame)) }
        o.set("role", .from(n.role))
        o.setIfPresent("subrole", n.subrole)
        o.setIfPresent("title", n.title)
        o.setIfPresent("label", n.label)
        o.setIfPresent("value", n.value)
        o.setIfPresent("placeholder", n.placeholder)
        o.setIfPresent("identifier", n.identifier)
        if let win = (n.role == "AXWindow" ? el : AXH.element(AXH.get(el, kAXWindowAttribute))) {
            o.setIfPresent("window", AXH.string(AXH.get(win, kAXTitleAttribute)))
            if let own = surface(c, of: win) { o.set("windowId", .int(Int(own.id))) }
        }
        o.set("secure", .bool(SecretText.isSecureRole(n.role, subrole: n.subrole)))
        if WebPage.isBrowser(c.app.bundleIdentifier) {
            let around = Pages.around(el)
            // What it would say is a page's words: on a password manager's the server hides them.
            let places = Pages.places(around ?? [])
            if !places.isEmpty { o.set("pages", .array(places.map { .string($0) })) }
            // Inside web content a login saved for the browser as an app is not the page's: only the site's is.
            if around?.isEmpty == false { o.set("webContent", true) }
            // In one of her browsers as its maker signed it, whose page the element is on: what the server picks her
            // Cofre's login by. A frame says its own origin, and whose page it is in when that is another's.
            if signedBrowser(c) {
                o.set("browser", true)
                let urls = (around ?? []).map(Pages.url)
                o.setIfPresent("pageOrigin", WebPage.origin(of: urls.first ?? nil))
                if urls.count > 1, WebPage.sameOrigin(urls) == nil { o.set("framedIn", .string(WebPage.place(of: urls.last ?? nil) ?? "unknown")) }
            }
        }
        o.set("actions", .array(n.actions.map { .string(StateText.compactRole($0)) }))
        o.set("line", .string(StateText.line(n)))
        // A point has no number whose reading could be held to: what is there now goes back with the step that presses it.
        if a.int("element") == nil { o.setIfPresent("mark", ControlMark(look(el), in: "")?.written) }
        return o.json
    }

    // MARK: Routes

    /// Whether a route may run now (lock policy, and whether bringing an app forward would disturb the person).
    static func routeAllowed(_ r: InputRoute, explicit: Bool) -> Bool {
        guard r.allowed(locked: Guard.locked, policy: lockPolicy) else { return false }
        if r == .foreground { return explicit || Guard.userIdleSeconds > 45 }
        return true
    }

    static func requireRoute(_ r: InputRoute, explicit: Bool) throws {
        guard routeAllowed(r, explicit: explicit) else {
            if Guard.locked { throw MacCtlError(ErrorCode.screenLocked, "the screen is locked: only background actions run") }
            throw MacCtlError(ErrorCode.needsForeground, "this step needs the app in front for a moment, and the person is using the Mac; retry with foreground: true if it is worth interrupting her")
        }
    }

    /// Finds the target AXWindow containing `point`, or falls back to the app's focused/main/first window.
    static func windowElement(_ c: Ctx, at point: CGPoint? = nil) -> AXUIElement? {
        if let point, AXIsProcessTrusted() {
            if let win = AXH.hit(c.appEl, at: point).flatMap(AXH.window) { return win }
            let wins = (try? windows(c)) ?? []
            if let matching = wins.first(where: { AXH.frame($0)?.contains(point) == true }) { return matching }
        }
        return (try? targetWindow(c, index: nil))?.el
    }

    /// Brings the app (and target window) forward, runs `body` with global events, and gives the front back to the previous app. Its keys
    /// go only while the app stays in front (Input.frontGuard): Input.frontLost says when they stopped.
    static func inForeground<T>(_ c: Ctx, window: AXUIElement? = nil, point: CGPoint? = nil, _ body: () throws -> T) async throws -> T {
        try Perm.requireEventPosting()
        let previous = Apps.frontmost()
        let resolvedWindow = window ?? windowElement(c, at: point)
        guard await Apps.activate(c.app, window: resolvedWindow) else {
            let diag = Windows.diagnose(targetPid: c.pid, targetEl: resolvedWindow, point: point)
            throw MacCtlError(ErrorCode.activationFailed, "could not bring \(c.name) to the front", info: diag.json)
        }
        defer {
            // Only while the app Faro brought forward is still there: one she went to meanwhile stays in front.
            if let p = previous, p.processIdentifier != c.pid, !Guard.locked, Apps.isFrontmost(c.pid) { Front.giveBack(to: p) }
        }
        try Safety.checkFrontmost(action: "operate")
        // Global events go to whatever is in front: only if that is still the app this step was judged on.
        guard Apps.isFrontmost(c.pid) else {
            let diag = Windows.diagnose(targetPid: c.pid, targetEl: resolvedWindow, point: point)
            throw MacCtlError(ErrorCode.activationFailed, "\(c.name) lost the front before the step ran (the person switched apps); nothing was sent", info: diag.json)
        }
        let outer = Input.frontGuard
        Input.frontGuard = { Apps.isFrontmost(c.pid) }
        defer { Input.frontGuard = outer }
        return try body()
    }

    /// The window a step's x/y were read from, while it is as it was pictured. Nil: they are of the whole screen.
    static func pictured(_ c: Ctx, _ step: Req) throws -> CGWindowInfo? {
        guard let w = (step.raw["pictured"] as? [String: Any]).map(Req.init), let id = w.int("id"), let at = w.point(),
              let width = w.double("w"), let height = w.double("h") else { return nil }
        let now = Windows.all(pid: c.pid).first { Int($0.id) == id }
        if let why = PicturedWindow.stale(then: CGRect(origin: at, size: CGSize(width: width, height: height)), now: now?.bounds) {
            throw MacCtlError(ErrorCode.pictureStale, "\(why); nothing was done")
        }
        return now
    }

    /// What a click at a point presses: in the window it was read from, though another of the app's covers it by now.
    static func hit(_ c: Ctx, at p: CGPoint, in pictured: CGWindowInfo?) -> AXUIElement? {
        guard let pictured, window(c, at: p)?.id != pictured.id else { return AXH.hit(c.appEl, at: p) }
        let behind = (try? windows(c))?.first { surface(c, of: $0)?.id == pictured.id }
        return behind.map { PicturedWindow.innermost(of: $0, at: p) { AXH.children($0).map { ($0, AXH.frame($0)) } } }
    }

    /// The window an element is in, as the window server knows it. Of two that cannot be told apart, the one in front
    /// if the app works in it.
    static func surface(_ c: Ctx, of el: AXUIElement) -> CGWindowInfo? {
        guard let win = AXH.window(of: el), let frame = AXH.frame(win) else { return nil }
        let own = VisibleWindow.own(Windows.all(pid: c.pid).filter(\.holdsContent), frame: frame,
                                    title: AXH.string(AXH.get(win, kAXTitleAttribute)), bounds: { $0.bounds }, name: { $0.title })
        if own != nil || AXH.bool(AXH.get(win, kAXMainAttribute)) != true { return own }
        return Windows.onScreen(pid: c.pid).first { $0.holdsContent && VisibleWindow.sameFrame($0.bounds, frame) }
    }

    /// The window of the app that takes an event at a point. For an element, the one in front there only if that shows
    /// it (a popover is a window of its own); another of the app's windows over it would take the event, so it is its
    /// own window then, or nil if that cannot be told.
    static func window(_ c: Ctx, at p: CGPoint, showing el: AXUIElement? = nil) -> CGWindowInfo? {
        let here = Windows.onScreen(pid: c.pid).filter { $0.shows && $0.bounds.contains(p) }
        guard let el else { return here.first(where: \.holdsContent) }
        guard let hit = AXH.hit(c.appEl, at: p), AXH.within(hit, el) || AXH.within(el, hit) else { return surface(c, of: el) }
        guard let front = here.first, !front.holdsContent else { return here.first }
        // Under something the app lays over the screen, or in a menu of its own.
        return surface(c, of: el).flatMap { own in here.first { $0.id == own.id } } ?? front
    }

    // MARK: Elements

    static func element(_ c: Ctx, _ step: Req) throws -> AXUIElement? {
        guard let id = step.int("element") else { return nil }
        guard let el = c.reg.element(id) else {
            throw MacCtlError(ErrorCode.refNotFound, "element \(id) is unknown for \(c.name); read the app state again")
        }
        let err = AXH.copy(el, kAXRoleAttribute).1
        if err == .invalidUIElement {
            throw MacCtlError(ErrorCode.refNotFound, "element \(id) is gone (the UI changed); read the app state again", info: twins(c, step))
        }
        try AXH.checkResponsive(err, app: c.name)
        return el
    }

    /// What a step is on: its element, or what the window it was read from has at its point.
    private static func target(_ c: Ctx, _ step: Req) throws -> AXUIElement? {
        if let el = try element(c, step) { return el }
        return try step.point().flatMap { hit(c, at: $0, in: try pictured(c, step)) }
    }

    private static func look(_ el: AXUIElement) -> ControlLook {
        ControlLook(el, visits: 60) { el in
            let f = AXH.fetch(el, ref: "", withActions: false)
            return (f.node, f.children)
        }
    }

    /// A control is acted on only while it says what it did when it was read, or judged at its point (`mark`, with the step).
    static func hold(_ c: Ctx, _ step: Req) throws {
        guard let mark = step.string("mark").flatMap(ControlMark.init) else { return }
        let el = try target(c, step), now = el.map(look)
        if let now, mark.holds(now) { return }
        var info = JSONObject()
        if let el, let now {
            info.set("now", .string(now.line))
            if WebPage.isBrowser(c.app.bundleIdentifier) { info.set("pages", .array(Pages.places(Pages.around(el) ?? []).map { .string($0) })) }
        }
        throw MacCtlError(ErrorCode.refChanged, "\(step.int("element").map { "element \($0)" } ?? "what is at that point") is not what was read any more; nothing was done", info: info.json)
    }

    /// The controls that say, in the same window, what one that is gone said: one alone is named (`twin`), of several,
    /// how many. They are in a state of the app nobody has read, so they are told and never used.
    private static func twins(_ c: Ctx, _ step: Req) -> JSON? {
        guard let mark = step.string("mark").flatMap(ControlMark.init), let window = Int(mark.window).flatMap(c.reg.element) else { return nil }
        let limits = CrawlLimits(maxDepth: 16, maxVisits: 1500, deadline: Date().addingTimeInterval(1))
        guard let root = try? Crawler.crawl(window, limits: limits, appName: c.name, idFor: { String(c.reg.id($0)) }).root else { return nil }
        var alike: [String] = []
        func look(_ n: TreeNode) {
            if ControlMark(ControlLook(n), in: mark.window) == mark { alike.append(n.ref) }
            n.children.forEach(look)
        }
        look(TreePruner.prune(root))
        return alike.isEmpty ? nil : alike.count == 1 ? ["twin": .string(alike[0])] : ["twins": .int(alike.count)]
    }

    static func center(_ el: AXUIElement) -> CGPoint? {
        guard let f = AXH.frame(el), f.width > 0, f.height > 0 else { return nil }
        return CGPoint(x: f.midX, y: f.midY)
    }

    static func focused(_ c: Ctx) -> AXUIElement? { AXH.element(AXH.get(c.appEl, kAXFocusedUIElementAttribute)) }

    /// Started by Faro in «Automático» (MACCTL_SECURE_TYPING=1): a step Faro marked `secret` may go into a password field.
    static let secureTyping = ProcessInfo.processInfo.environment["MACCTL_SECURE_TYPING"]

    /// Passwords are typed by the person only (Faro hands her the keyboard), except a step Faro marked `secret` when it
    /// started this helper in «Automático»: a text the person gave in the conversation, or her own vault's password.
    static func refuseSecure(_ el: AXUIElement?, marked: Bool = false) throws {
        guard let el else { return }
        if SecureTyping.allowed(env: secureTyping, stepMarked: marked) { return }
        if isPassword(el) {
            throw MacCtlError(ErrorCode.secureField, "that is a password field: only the person types there (hand her the control)")
        }
    }

    static func isPassword(_ el: AXUIElement) -> Bool {
        let (v, _) = AXH.multi(el, [kAXRoleAttribute, kAXSubroleAttribute])
        return SecretText.isSecureRole(AXH.string(v[0]), subrole: AXH.string(v[1]))
    }

    /// The app is one of her browsers as its maker signed it (WebPage.signed): the running process, not what it
    /// calls itself.
    static func signedBrowser(_ c: Ctx) -> Bool {
        WebPage.isSigned(pid: c.pid, bundleId: c.app.bundleIdentifier)
    }

    /// The site of the page an element is on, read from the browser (never from what the page says of itself), when
    /// every document around the element is of that site (WebPage.sameOrigin): a field inside a frame of another
    /// site, or under a document whose address is not a site's (`about:blank`, a local file), answers nothing.
    static func pageOrigin(_ el: AXUIElement) -> String? {
        Pages.around(el).flatMap { WebPage.sameOrigin($0.map(Pages.url)) }
    }

    /// A step that carries `pageOrigin` holds a secret Faro chose for that site (her Cofre's password for the page
    /// the field was on when the server looked). Between that look and this write the tab can navigate or the page
    /// can swap the field, so it is checked again here, where the text is written: still a password field, still on
    /// a page of that origin and inside no page of another, in a browser its maker signed.
    static func requirePage(_ el: AXUIElement, _ s: Req, _ c: Ctx) throws {
        guard let expected = s.string("pageOrigin") else { return }
        guard signedBrowser(c), isPassword(el), pageOrigin(el) == expected else {
            throw MacCtlError(ErrorCode.pageChanged, "the page changed: that is no longer a password field of a page of \(expected) alone; nothing was written")
        }
    }

    /// Keys land on whatever holds the focus when they arrive: a secret is typed only while its field is still a
    /// password field, still the one with the focus and, when the keys go to the front, in the app still in front.
    /// The focus is the app's word (its focused element is that field). An app that names no focused element while
    /// it is behind is taken at the field's own word, except for a secret pinned to a page (`strict`), where a
    /// browser always names it.
    static func holdsKeys(_ el: AXUIElement, _ c: Ctx, front: Bool, strict: Bool) -> Bool {
        guard isPassword(el), !front || Apps.isFrontmost(c.pid) else { return false }
        if let holder = focused(c) { return CFEqual(holder, el) }
        return !strict && AXH.bool(AXH.get(el, kAXFocusedAttribute)) == true
    }

    static func summary(_ c: Ctx, _ el: AXUIElement) -> JSON {
        .string(StateText.line(AXH.fetch(el, ref: String(c.reg.id(el)), withActions: false).node))
    }
}

// MARK: - Screenshots of one window

@MainActor
enum Snap {
    /// Captures the window (even when covered by others) through ScreenCaptureKit. Image pixel (px, py) is screen
    /// point (origin.x + px / scale, origin.y + py / scale).
    static func window(_ c: Engine.Ctx, _ win: AXUIElement?, out: String?, maxWidth: Int, only: CGWindowInfo? = nil,
                       title: String? = nil) async throws -> JSON {
        try Perm.requireScreenRecording()
        var info = only
        if info == nil {
            // One that has just opened or is still moving is found a moment later.
            Apps.wait(timeout: 0.4) {
                info = win.map { Engine.surface(c, of: $0) } ?? Windows.frontWindow(pid: c.pid)
                return info != nil
            }
        }
        guard let info else {
            throw MacCtlError(ErrorCode.noWindow, "\(c.name) has no capturable window (minimized or in another Space?)")
        }
        let path = out ?? (NSTemporaryDirectory() as NSString).appendingPathComponent("macctl-\(UUID().uuidString).png")
        var o = JSONObject(try await Screenshot.captureWindow(id: info.id, rect: info.bounds, out: path, maxWidth: maxWidth) { owner, bounds in
            guard only != nil else { return }
            try Guard.requireInteractiveSession()
            let current = try Engine.requireFront(c, window: win)
            guard VisibleWindow.sameFrame(bounds, info.bounds),
                  win.flatMap({ AXH.string(AXH.get($0, kAXTitleAttribute)) }) == title,
                  VisibleWindow.unchanged(pid: c.pid, id: info.id, frame: info.bounds,
                                          owner: owner, window: current?.id, bounds: current?.bounds) else {
                throw MacCtlError(ErrorCode.captureRaced, "the active window changed during the capture")
            }
        })
        o.set("windowId", .int(Int(info.id)))
        return o.json
    }
}
