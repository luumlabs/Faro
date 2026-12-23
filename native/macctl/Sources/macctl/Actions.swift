import AppKit
import ApplicationServices
import MacCtlCore

/// A request's arguments (parsed JSON), with lenient typed accessors.
struct Req {
    let raw: [String: Any]
    init(_ raw: [String: Any]) { self.raw = raw }

    func string(_ k: String) -> String? {
        if let s = raw[k] as? String { return s }
        if let n = raw[k] as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() { return n.stringValue }
        return nil
    }

    func requireString(_ k: String) throws -> String {
        guard let s = string(k), !s.trimmingCharacters(in: .whitespaces).isEmpty else {
            throw MacCtlError(ErrorCode.usage, "missing '\(k)'")
        }
        return s
    }

    func int(_ k: String) -> Int? {
        if let n = raw[k] as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() { return n.intValue }
        if let s = raw[k] as? String { return Int(s.trimmingCharacters(in: .whitespaces)) }
        return nil
    }

    func double(_ k: String) -> Double? {
        if let n = raw[k] as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() { return n.doubleValue.isFinite ? n.doubleValue : nil }
        if let s = raw[k] as? String { return Double(s.trimmingCharacters(in: .whitespaces)) }
        return nil
    }

    func bool(_ k: String) -> Bool? {
        if let n = raw[k] as? NSNumber { return n.boolValue }
        if let s = raw[k] as? String { return ["1", "true", "yes"].contains(s.lowercased()) }
        return nil
    }

    func point(_ x: String = "x", _ y: String = "y") -> CGPoint? {
        guard let px = double(x), let py = double(y) else { return nil }
        return CGPoint(x: px, y: py)
    }

    func steps() -> [Req]? { (raw["steps"] as? [Any])?.compactMap { ($0 as? [String: Any]).map(Req.init) } }
}

/// What one step did and how it reached the app.
struct StepResult {
    var action: String
    var route: InputRoute
    var element: JSON?
    var note: String?
    /// What it did was read back: the app is not waited for.
    var seen = false
    /// It is known not to have done what it was for: its field does not hold the text, or did not take the focus.
    var missed = false
    /// The control a plain press was made on.
    var pressed: PressMemory.Control?
    var observationError: String?

    /// How long an app that says nothing of the step is given to show what it did (Pulse.wait).
    var patience: TimeInterval { seen ? 0 : route == .ax ? 0.12 : 0.25 }

    var json: JSON {
        var o = JSONObject()
        o.set("action", .string(action))
        o.set("route", .string(route.rawValue))
        if let element { o.set("element", element) }
        if let note { o.set("note", .string(note)) }
        return o.json
    }
}

@MainActor
enum Act {
    static let maxSteps = 30
    private static var cursorConversation: String?

    static func delivered(_ action: String, _ result: Cua.Delivery, element: JSON? = nil) -> StepResult {
        StepResult(action: action, route: result.route, element: element, seen: result.effect == .confirmed, observationError: result.observationError)
    }

    @discardableResult
    static func cursor(_ point: CGPoint?, _ c: Engine.Ctx, of el: AXUIElement? = nil) -> Int {
        Overlay.record(point, pid: c.pid, window: point.flatMap { Engine.window(c, at: $0, showing: el)?.id }, conversation: cursorConversation)
    }

    /// Runs steps in order on one app, then returns its state.
    static func run(_ a: Req) async throws -> JSON {
        // Taken before anything that can take a while (launching the app can take seconds): a «Tomar el control» that
        // arrives during it stops this act too.
        let interruptions = Flags.shared.interruptions
        let previousConversation = cursorConversation
        cursorConversation = a.string("conversationId")
        defer { cursorConversation = previousConversation }
        let session = a.string("session")
        try Session.checkCanAct(session)
        try Guard.requireInteractiveSession()
        Session.beginAct(session, agent: a.string("agent"))
        defer { Session.finishAct() }
        let front = a.bool("frontOnly") == true
        let c = try await Engine.context(a.string("app"), action: "operate", launch: !front)
        guard let steps = a.steps(), !steps.isEmpty else { throw MacCtlError(ErrorCode.usage, "act: 'steps' must be a non-empty list") }
        guard steps.count <= maxSteps else { throw MacCtlError(ErrorCode.invalidArgument, "act: at most \(maxSteps) steps per call") }
        let explicitForeground = a.bool("foreground") == true
        let window = (try? Engine.targetWindow(c, index: nil))?.flatMap { $0.el }
        let near = window.flatMap { AXH.frame($0) }
        // In a browser, the pages these steps act on (the window's now, and each element's own): what a step says
        // of its element is a page's words, which the server hides on a password manager's.
        let browser = WebPage.isBrowser(c.app.bundleIdentifier)
        var touched = browser ? window.map { Pages.top(of: $0) } ?? [] : []
        var results: [JSON] = []
        var stopped: String?
        var observationError: String?
        func takenOver(_ i: Int, _ step: Req) -> StepError? {
            guard Flags.shared.interruptions != interruptions else { return nil }
            return StepError(index: i, action: step.string("action") ?? "?", done: results,
                             error: MacCtlError(ErrorCode.personControl, "the person has taken control of the Mac; wait until she gives it back"))
        }
        // `then`: the step that goes next in a request of its own, looked at as if it went in this one.
        let coming = Array(steps.dropFirst()) + ((a.raw["then"] as? [String: Any]).map { [Req($0)] } ?? [])
        let pulse = Pulse(c)
        defer { pulse.end() }
        var openings = Openings(c)
        var last: StepResult?
        var worked = Engine.Worked()
        for (i, step) in steps.enumerated() {
            if let e = takenOver(i, step) { throw e }
            let r: StepResult
            do {
                try Session.checkCanAct(session)
                try Guard.requireInteractiveSession()
                Session.touch(session, agent: a.string("agent"), app: c.name, near: near)
                let named = (browser || front) ? try Engine.element(c, step) : nil
                if browser, let named { touched += Pages.around(named) ?? [] }
                if front {
                    var points = [step.point(), step.point("from_x", "from_y"), step.point("to_x", "to_y")].compactMap { $0 }
                    if let named {
                        // The helper's element registry spans every window of this process.
                        // Revalidate the actual AX relation, even after a server-side describe.
                        guard let window, CFEqual(window, named) ||
                                AXH.element(AXH.get(named, kAXWindowAttribute)).map({ CFEqual($0, window) }) == true
                        else { throw MacCtlError(ErrorCode.noWindow, "the control moved to a different window") }
                        if step.string("action") == "click", let center = Engine.center(named) { points.append(center) }
                    }
                    let pictured = (step.raw["pictured"] as? [String: Any]).flatMap { Req($0).int("id") }
                    guard Int(c.pid) == a.int("frontPid"),
                          let surface = try Engine.requireFront(c, window: window),
                          Int(surface.id) == a.int("frontWindowId"),
                          VisibleWindow.accepts(points: points, in: surface.bounds, id: surface.id, pictured: pictured) else {
                        throw MacCtlError(ErrorCode.noWindow, "the active window changed; read it again before acting")
                    }
                    try Guard.requireInteractiveSession()
                    if let e = takenOver(i, step) { throw e }
                }
                // With her at the app Faro works in, what a step opens is hers to see.
                if !front { Front.hold() }
                defer { Front.stepped() }
                if step.string("action") != "wait" { worked = Engine.works(c, step) }
                pulse.listen()
                r = try await perform(step, c, explicitForeground: explicitForeground || step.bool("foreground") == true)
            } catch let e as MacCtlError {
                throw StepError(index: i, action: step.string("action") ?? "?", done: results, error: e)
            }
            results.append(r.json)
            last = r
            observationError = r.observationError
            // What comes next counts on it.
            if r.missed { stopped = "missed" }
            if r.missed || observationError != nil { break }
            if let e = takenOver(i, step) { throw e }
            if Flags.shared.abortRequested {
                throw StepError(index: i, action: step.string("action") ?? "?", done: results,
                                error: MacCtlError(ErrorCode.cancelled, "the person stopped the agent"))
            }
            guard i < coming.count else { break }
            pulse.wait(patience: r.patience, limit: 0.5)
            if pulse.answered { learned(r, answered: true) }
            if !openings.goesOn(coming[i], menuOpen: pulse.menuOpen) { stopped = "opened"; break }
        }
        var o = JSONObject()
        o.set("ok", .bool(results.count == steps.count))
        if c.launched {
            o.set("launched", true)
            o.set("launchedAt", .from(Apps.process(c.app).launched))
            o.set("app", Apps.info(c.app))
        }
        if results.count < steps.count { o.set("remainingSteps", .int(steps.count - results.count)) }
        o.setIfPresent("stopped", stopped)
        o.set("steps", .array(results))
        let places = Pages.places(touched)
        if !places.isEmpty { o.set("pages", .array(places.map { .string($0) })) }
        if let observationError {
            o.set("observationError", ["code": .string(observationError)])
            return o.json
        }
        if a.bool("state") != false || stopped != nil {
            var st = a.raw
            st["app"] = String(c.pid)
            let pressed = steps.prefix(results.count).contains { StepKind.presses(action: $0.string("action") ?? "", text: $0.string("text"), key: $0.string("key")) }
            do {
                pulse.wait(patience: 0.25, limit: 1)
                var state = try await Engine.state(c, Req(st), after: worked)
                // A press that shows nothing yet usually shows it a moment later (a list loading, a message going out).
                // Reporting no change now is how an agent ends up pressing twice: look once more.
                if pressed, state.still, !Flags.shared.abortRequested {
                    pulse.listen()
                    pulse.wait(patience: 0.75, limit: 1.5)
                    state = try await Engine.state(c, Req(st), after: worked)
                }
                // Of a window she is looking at it is not known whether it reads as before.
                if let last, pulse.answered || !front { learned(last, answered: pulse.answered || !state.still) }
                o.set("state", state.json)
            } catch {
                // Any observation failure (lock, capture, closed window) must preserve submitted inputs.
                o.set("observationError", ["code": .string(Guard.refresh() ? ErrorCode.screenLocked : (error as? MacCtlError)?.code ?? ErrorCode.actionFailed)])
            }
        }
        return o.json
    }

    static func perform(_ s: Req, _ c: Engine.Ctx, explicitForeground fg: Bool) async throws -> StepResult {
        let action = (s.string("action") ?? "").lowercased()
        // Only set_value checks the page again where it writes (Engine.requirePage): a pin on any other step
        // would be a secret going out unchecked.
        if s.string("pageOrigin") != nil, !["set_value", "setvalue"].contains(action) {
            throw MacCtlError(ErrorCode.invalidArgument, "pageOrigin goes with set_value only")
        }
        try Engine.hold(c, s)
        switch action {
        case "click": return try await click(s, c, fg)
        case "secondary", "perform_secondary_action", "press": return try secondary(s, c)
        case "set_value", "setvalue": return try await setValue(s, c, fg)
        case "type", "type_text": return try await typeText(s, c, fg)
        case "key", "press_key": return try await key(s, c, fg)
        case "scroll": return try await scroll(s, c, fg)
        case "drag": return try await drag(s, c, fg)
        case "select_text": return try selectText(s, c)
        case "paste": return try await paste(s, c, fg)
        case "focus": return try focus(s, c)
        case "menu": return try menu(s, c)
        case "wait":
            Apps.wait(timeout: min(5, max(0, s.double("seconds") ?? 0.5))) { Flags.shared.abortRequested }
            return StepResult(action: "wait", route: .ax, seen: true)
        default:
            throw MacCtlError(ErrorCode.invalidArgument, "unknown step action '\(action)' (click, secondary, set_value, type, key, scroll, drag, select_text, paste, focus, menu, wait)")
        }
    }

    // MARK: Click

    private static var presses = PressMemory()

    private static func learned(_ r: StepResult, answered: Bool) {
        if let control = r.pressed { presses.pressed(control, byPointer: r.route != .ax, answered: answered) }
    }

    /// What a tap of hers in the live view may activate (LiveTap); a click of the agent's is Press.
    static let primaryActions = ["AXPress", "AXConfirm", "AXPick", "AXOpen"]
    static let textRoles = Press.textRoles

    private static func shouldForegroundRecover(explicitFg: Bool) -> Bool {
        !explicitFg && Engine.routeAllowed(.foreground, explicit: false)
    }

    /// Runs a Cua background delivery, retrying once for transient pre-dispatch refusals (`lane_busy`, `px_frame_mismatch`).
    private static func tryCua(_ work: () async throws -> Cua.Delivery?) async throws -> Cua.Delivery? {
        do {
            return try await work()
        } catch let e as MacCtlError where e.code == ErrorCode.cuaRefused {
            if CuaFailure.isRetryableCuaRefusal(e.info?["refusalCode"]?.stringValue) {
                Apps.pause(0.15)
                return try await work()
            }
            throw e
        }
    }

    static func click(_ s: Req, _ c: Engine.Ctx, _ fg: Bool) async throws -> StepResult {
        guard let button = Input.Button(rawValue: shortButton(s.string("button") ?? "left")) else {
            throw MacCtlError(ErrorCode.invalidArgument, "button must be left, right or middle")
        }
        let count = min(3, max(1, s.int("count") ?? 1))
        let mods = try s.string("modifiers").map { try KeyCombo.parseModifiers($0) } ?? []

        if let el = try Engine.element(c, s) {
            try refuseCopyItem(el, c)
            let summary = Engine.summary(c, el)
            let role = AXH.string(AXH.get(el, kAXRoleAttribute))
            let available = AXH.actions(el)
            // In front the pointer clicks, except on what opens a menu or is in one: it closes as the front goes back.
            let menus = role?.hasPrefix("AXMenu") == true || role == "AXPopUpButton"
            let way = !mods.isEmpty || fg && button == .left && !menus ? nil :
                Press.of(button: button.rawValue, count: count, role: role, actions: available, selectable: { AXH.isSettable(el, kAXSelectedAttribute) })
            let control = remembered(way, el, role: role, c)
            let pointer = control.map(presses.pointerFirst) == true && uncovered(el, c)
            if let way, !pointer, var r = try press(el, way, c, summary: summary) {
                r.pressed = control
                return r
            }
            let p = try shown(el, actions: available)
            var r = try await clickPoint(p, c, button: button, count: count, mods: mods, fg: fg || pointer && !menus && Engine.routeAllowed(.foreground, explicit: false), on: el)
            r.element = summary
            r.pressed = control
            return r
        }
        guard let p = s.point() else { throw MacCtlError(ErrorCode.usage, "click needs 'element' or 'x' and 'y'") }
        let pictured = try Engine.pictured(c, s)
        let hit = Engine.hit(c, at: p, in: pictured)
        // A point on a context menu's Copy is that item too.
        if let hit, PrivateInput.shared.anySecret(pid: c.pid) {
            try refuseCopyItem(hit, c)
            if let parent = AXH.element(AXH.get(hit, kAXParentAttribute)) { try refuseCopyItem(parent, c) }
        }
        var control: PressMemory.Control?
        if !fg, count == 1, mods.isEmpty, let hit {
            if button == .left {
                let role = AXH.string(AXH.get(hit, kAXRoleAttribute)), way = Press.at(role: role, actions: AXH.actions(hit))
                control = remembered(way, hit, role: role, c)
                if let way, control.map(presses.pointerFirst) != true, var r = try press(hit, way, c, at: p, summary: Engine.summary(c, hit)) {
                    r.pressed = control
                    return r
                }
            } else if button == .right, leftOnly(hit, c), let owner = above(hit, offering: "AXShowMenu"),
                      let r = try press(owner, .perform("AXShowMenu"), c, at: p, summary: Engine.summary(c, owner)) {
                return r
            }
        }
        var r = try await clickPoint(p, c, button: button, count: count, mods: mods, fg: fg, on: hit, in: pictured)
        r.pressed = control
        return r
    }

    /// Where the pointer clicks an element: the middle of what is in view of it, once some is. On one scrolled away it
    /// would press what is drawn in its place.
    private static func shown(_ el: AXUIElement, actions: [String]) throws -> CGPoint {
        guard Engine.center(el) != nil else {
            throw MacCtlError(ErrorCode.actionFailed, "element has no on-screen frame to click; try a secondary action from its list")
        }
        var areas: [AXUIElement] = []
        var around = AXH.element(AXH.get(el, kAXParentAttribute))
        for _ in 0..<40 {
            guard let node = around, let role = AXH.string(AXH.get(node, kAXRoleAttribute)), role != "AXWindow", !AXH.surfaces.contains(role) else { break }
            if role == "AXScrollArea" { areas.append(node) }
            around = AXH.element(AXH.get(node, kAXParentAttribute))
        }
        func inView() -> CGPoint? {
            let part = areas.compactMap(AXH.frame).reduce(AXH.frame(el) ?? .null) { $0.intersection($1) }
            return part.isEmpty ? nil : CGPoint(x: part.midX, y: part.midY)
        }
        if let p = inView() { return p }
        if actions.contains("AXScrollToVisible") {
            AXH.perform(el, "AXScrollToVisible")
        } else {
            for area in areas {
                guard let item = AXH.frame(el), let view = AXH.frame(area) else { continue }
                _ = move(area, dx: item.maxX > view.minX && item.minX < view.maxX ? 0 : item.midX - view.midX,
                         dy: item.maxY > view.minY && item.minY < view.maxY ? 0 : item.midY - view.midY)
            }
        }
        Apps.wait(timeout: 0.5, interval: 0.03) { inView() != nil }
        guard let p = inView() else {
            throw MacCtlError(ErrorCode.actionFailed, "the element is scrolled out of view and did not come into it; scroll to it first")
        }
        return p
    }

    /// A press through accessibility is the one that may do nothing and say it did.
    private static func remembered(_ way: Press?, _ el: AXUIElement, role: String?, _ c: Engine.Ctx) -> PressMemory.Control? {
        guard way == .perform("AXPress"), role?.hasPrefix("AXMenuItem") != true else { return nil }
        return PressMemory.Control(app: c.app.bundleIdentifier ?? c.name, pid: c.pid, number: c.reg.id(el), role: role ?? "")
    }

    /// Whether the app has the element itself at its center: scrolled away or under something of the app, the pointer
    /// would press another.
    private static func uncovered(_ el: AXUIElement, _ c: Engine.Ctx) -> Bool {
        Engine.center(el).flatMap { AXH.hit(c.appEl, at: $0) }.map { AXH.within($0, el) } == true
    }

    /// A page of Chromium takes a right click sent to its process for a left one.
    private static func leftOnly(_ el: AXUIElement, _ c: Engine.Ctx) -> Bool { c.make == .chromium && onPage(el) }

    private static func above(_ el: AXUIElement, offering action: String) -> AXUIElement? {
        var node: AXUIElement? = el
        for _ in 0..<6 {
            guard let at = node else { return nil }
            if AXH.actions(at).contains(action) { return at }
            node = AXH.element(AXH.get(at, kAXParentAttribute))
        }
        return nil
    }

    static func shortButton(_ b: String) -> String {
        switch b.lowercased() {
        case "l": return "left"
        case "r": return "right"
        case "m": return "middle"
        default: return b.lowercased()
        }
    }

    /// A click made through accessibility. Nil when the app says it did not do it: the pointer may, then. One it has
    /// not answered yet is under way (a dialog the press opened holds the answer), and pressing again would do it twice.
    private static func press(_ el: AXUIElement, _ way: Press, _ c: Engine.Ctx, at p: CGPoint? = nil, summary: JSON) throws -> StepResult? {
        let visit = cursor(p ?? Engine.center(el), c, of: el)
        try Cua.checkCancellation()
        let err: AXError
        var note: String?
        switch way {
        case .perform(let action):
            err = AXH.perform(el, action)
            if action == "AXShowMenu" { note = "context menu" }
        case .focus: (err, note) = (takesFocus(el, c) ? .success : .failure, "focused")
        case .select: (err, note) = (AXH.set(el, kAXSelectedAttribute, kCFBooleanTrue), "selected")
        }
        guard err == .success || err == .cannotComplete else { return nil }
        Overlay.pressed(visit)
        return StepResult(action: "click", route: .ax, element: summary, note: note)
    }

    /// A click by pointer on an element, or on whatever is at the point (of the window it was `pictured` from). The
    /// target app was checked when the step began; events for its process reach only it, whatever other app covers that
    /// point on screen. In front, the app that really is in front is checked again.
    static func clickPoint(_ p: CGPoint, _ c: Engine.Ctx, button: Input.Button, count: Int, mods: KeyModifiers, fg: Bool, on el: AXUIElement?, in pictured: CGWindowInfo? = nil) async throws -> StepResult {
        let visit = cursor(p, c, of: el)
        let result = try await deliverClick(p, c, button: button, count: count, mods: mods, fg: fg, on: el, in: pictured)
        Overlay.pressed(visit)
        return result
    }

    private static func deliverClick(_ p: CGPoint, _ c: Engine.Ctx, button: Input.Button, count: Int, mods: KeyModifiers, fg: Bool, on el: AXUIElement?, in pictured: CGWindowInfo?) async throws -> StepResult {
        let press = { Input.click(at: p, button: button, count: count, modifiers: mods) }
        if fg, Engine.routeAllowed(.foreground, explicit: true) { return try await inFront(c, "click", at: p, on: el, in: pictured, press) }
        if button == .right, let el, leftOnly(el, c) {
            try Engine.requireRoute(.foreground, explicit: false)
            return try await inFront(c, "click", at: p, on: el, in: pictured, press)
        }
        try Engine.requireRoute(.pid, explicit: false)
        try Perm.requireEventPosting()
        let target = try receiver(c, at: p, of: el, in: pictured)
        // Faro's own cursor shows the action; the engine delivering it is Cua when Faro has it, whose click reaches a
        // window that is not in front without moving the person's pointer. Our synthesis stays as the fallback.
        if let target {
            do {
                if let delivery = try await tryCua({ try await Cua.pixelClick(at: p, button: buttonToken(button), count: count, modifiers: mods, window: target) }) {
                    return delivered("click", delivery)
                }
            } catch let e as MacCtlError where e.code == ErrorCode.cuaRefused && shouldForegroundRecover(explicitFg: fg) {
                return try await inFront(c, "click", at: p, on: el, in: pictured, note: recovered, press)
            }
        }
        try Cua.checkCancellation()
        Input.preservingPointer { Input.toProcess(c.pid, window: target?.id, press) }
        return StepResult(action: "click", route: .pid, note: "sent to the app in the background; if nothing changed, retry with foreground: true")
    }

    private static let recovered = "recovered in foreground after cua refusal"

    /// Pointer input at a point with the app in front for a moment.
    private static func inFront(_ c: Engine.Ctx, _ action: String, at p: CGPoint, on el: AXUIElement?, in pictured: CGWindowInfo?, note: String? = nil, _ input: () -> Void) async throws -> StepResult {
        let win = el.flatMap(AXH.window) ?? Engine.windowElement(c, at: p)
        try await Engine.inForeground(c, window: win, point: p) {
            let target = try receiver(c, at: p, of: el, in: pictured)
            guard el == nil && pictured == nil || target?.id == Engine.window(c, at: p)?.id else { throw covered(c) }
            try Safety.checkPoint(p, action: action, targetPID: c.pid, targetWindow: win, targetWindowId: target?.id)
            Input.preservingPointer(input)
        }
        return StepResult(action: action, route: .foreground, note: note)
    }

    /// The window an event at a point goes to: the one the point was read from, or Engine.window. One meant for an
    /// element that would land in another window is not sent.
    private static func receiver(_ c: Engine.Ctx, at p: CGPoint, of el: AXUIElement?, in pictured: CGWindowInfo?) throws -> CGWindowInfo? {
        let window = pictured ?? Engine.window(c, at: p, showing: el)
        if el != nil, window == nil { throw covered(c) }
        return window
    }

    private static func covered(_ c: Engine.Ctx) -> MacCtlError {
        MacCtlError(ErrorCode.windowCovered, "another window of \(c.name) is in front at that point; nothing was sent")
    }

    /// Cua names the buttons in its own tool set.
    static func buttonToken(_ b: Input.Button) -> String {
        switch b {
        case .left: return "left"
        case .right: return "right"
        case .middle: return "middle"
        }
    }

    // MARK: Accessibility actions

    static func secondary(_ s: Req, _ c: Engine.Ctx) throws -> StepResult {
        guard let el = try Engine.element(c, s) else { throw MacCtlError(ErrorCode.usage, "secondary needs 'element'") }
        try refuseCopyItem(el, c)
        let requested = s.string("name") ?? s.string("axAction") ?? "AXPress"
        let available = AXH.actions(el)
        let action = AXActionName.resolve(requested, available: available)
            ?? AXActionName.resolve(axName(requested), available: available)
        guard let action else {
            let shown = available.isEmpty ? "none" : available.map { StateText.compactRole(AXActionName.display($0)) }.joined(separator: ", ")
            throw MacCtlError(ErrorCode.actionUnsupported, "the element does not offer '\(requested)'; its actions: \(shown)")
        }
        let visit = cursor(Engine.center(el), c, of: el)
        let err = AXH.perform(el, action)
        guard err == .success || err == .cannotComplete else {
            throw MacCtlError(ErrorCode.actionFailed, "\(requested) failed: \(AXH.describe(err))")
        }
        if primaryActions.contains(action) { Overlay.pressed(visit) }
        return StepResult(action: "secondary", route: .ax, element: Engine.summary(c, el))
    }

    /// An action as accessibility calls it, from its short name («Press», «ShowMenu»).
    private static func axName(_ s: String) -> String {
        let t = s.trimmingCharacters(in: .whitespaces)
        if t.hasPrefix("AX") { return t }
        let known = ["press": "AXPress", "showmenu": "AXShowMenu", "confirm": "AXConfirm", "cancel": "AXCancel",
                     "raise": "AXRaise", "increment": "AXIncrement", "decrement": "AXDecrement", "pick": "AXPick",
                     "open": "AXOpen", "scrolltovisible": "AXScrollToVisible"]
        return known[t.lowercased()] ?? "AX" + t.prefix(1).uppercased() + t.dropFirst()
    }

    static func focus(_ s: Req, _ c: Engine.Ctx) throws -> StepResult {
        guard let el = try Engine.element(c, s) else { throw MacCtlError(ErrorCode.usage, "focus needs 'element'") }
        cursor(Engine.center(el), c, of: el)
        let there: Bool
        if AXH.string(AXH.get(el, kAXRoleAttribute)) == "AXWindow" {
            AXH.set(el, kAXMainAttribute, kCFBooleanTrue)
            AXH.perform(el, kAXRaiseAction)
            there = Apps.wait(timeout: 0.35, interval: 0.02) {
                AXH.bool(AXH.get(el, kAXMainAttribute)) == true || AXH.element(AXH.get(c.appEl, kAXFocusedWindowAttribute)).map { CFEqual($0, el) } == true
            }
        } else {
            // A group, a list, a cell: the focus may end up in something of it, or in what holds it.
            there = takesFocus(el, c, holds: { keysReach(el, c) != false })
        }
        return StepResult(action: "focus", route: .ax, element: Engine.summary(c, el), note: there ? nil : elsewhere, seen: there, missed: !there)
    }

    private static let elsewhere = "it did not take the app's focus: what is typed without an element goes elsewhere"

    static func menu(_ s: Req, _ c: Engine.Ctx) throws -> StepResult {
        let path = try MenuPath.parse(try s.requireString("path"))
        // Copy and Cut from the menu take the focused field's text out, as their shortcuts do.
        if let last = path.last, PrivateInput.shared.secretFocused(pid: c.pid, focus: Engine.focused(c)), CopyItem.isCopyTitle(last, copyTitles(c)) {
            throw takingSecret()
        }
        // Menu items are pressed through accessibility; the app does not need to be in front.
        let pressed = try Input.toProcess(c.pid) {
            do {
                return try MenuWalker.run(appEl: c.appEl, appName: c.name, path: path, openMenus: false)
            } catch let e as MacCtlError where e.code == ErrorCode.menuNotFound && path.count > 1 {
                return try MenuWalker.run(appEl: c.appEl, appName: c.name, path: path, openMenus: true)
            }
        }
        return StepResult(action: "menu", route: .ax, element: .string(pressed))
    }

    // MARK: Values and text

    static func setValue(_ s: Req, _ c: Engine.Ctx, _ fg: Bool) async throws -> StepResult {
        guard let el = try Engine.element(c, s) else { throw MacCtlError(ErrorCode.usage, "set_value needs 'element'") }
        let value = s.string("value") ?? s.string("text") ?? ""
        try Engine.refuseSecure(el, marked: s.bool("secret") == true)
        // A secret pinned to a page goes to that page's password field or nowhere: checked before anything is
        // touched, and again at each place below where the text is written.
        try Engine.requirePage(el, s, c)
        cursor(Engine.center(el), c, of: el)
        let role = AXH.string(AXH.get(el, kAXRoleAttribute)) ?? ""
        let secureField = SecretText.isSecureRole(role, subrole: AXH.string(AXH.get(el, kAXSubroleAttribute)))
        // The field decides, whether the text is marked secret or not (TypingRoute).
        guard TypingRoute.ordinaryField(secureField: secureField, pinnedToPage: s.string("pageOrigin") != nil) else {
            // What Faro writes into a password field is hers alone from here on: the field is not read back and
            // its app is not pictured, whatever the app does with the field next (PrivateInput). Marked before the
            // write, and nothing is written if it cannot be.
            try PrivateInput.shared.markSecret(el, pid: c.pid)
            // A password field is written through accessibility or typed, never one after the other: it reads back
            // as bullets, so a write that landed cannot be told from one that did not by comparing text, and typing
            // «to make sure» doubles the password wherever the select-all before it does not reach the field (a
            // browser window that is not in front).
            if hears(el, c), AXH.isSettable(el, kAXValueAttribute), try setSecret(el, value, s, c) {
                return StepResult(action: "set_value", route: .ax, element: Engine.summary(c, el))
            }
            let route = try await typeSecret(value, into: el, s, c, fg: fg, replace: true)
            return StepResult(action: "set_value", route: route, element: Engine.summary(c, el))
        }
        if role == "AXPopUpButton" || role == "AXMenuButton" { return try choose(value, from: el, c) }
        if !textRoles.contains(role), let set = try setControl(el, role: role, to: value, c) { return set }
        return try await write(value, into: el, c, fg: fg, replace: true, action: "set_value")
    }

    /// Opens a pop-up's menu and picks the option by its title.
    private static func choose(_ value: String, from el: AXUIElement, _ c: Engine.Ctx) throws -> StepResult {
        func options() -> [AXUIElement] {
            AXH.children(el).filter { AXH.string(AXH.get($0, kAXRoleAttribute)) == "AXMenu" }.flatMap(AXH.children)
        }
        AXH.perform(el, kAXPressAction)
        var items: [AXUIElement] = []
        Apps.wait(timeout: 1, interval: 0.03) { items = options(); return !items.isEmpty }
        let titles = items.map { AXH.string(AXH.get($0, kAXTitleAttribute)) }
        guard let i = MenuPath.match(value, in: titles) else {
            Input.toProcess(c.pid) { Input.pressKeyCode(53) }
            if items.isEmpty { throw MacCtlError(ErrorCode.actionFailed, "its menu did not open; nothing was chosen") }
            throw MacCtlError(ErrorCode.actionFailed, "no option '\(value)'; options: \(titles.compactMap { TextUtil.nonEmpty($0) }.joined(separator: ", "))")
        }
        AXH.perform(items[i], kAXPressAction)
        // The menu blinks and goes before a pop-up shows the option; a button with a menu never shows it.
        let commands = AXH.string(AXH.get(el, kAXRoleAttribute)) == "AXMenuButton"
        let chosen = Apps.wait(timeout: 0.8, interval: 0.03) { commands ? options().isEmpty : Self.text(of: el) == titles[i] }
        return StepResult(action: "set_value", route: .ax, element: Engine.summary(c, el), seen: chosen && !commands)
    }

    /// The value of a control that is no text field, through accessibility. Nil: it did not take it.
    private static func setControl(_ el: AXUIElement, role: String, to value: String, _ c: Engine.Ctx) throws -> StepResult? {
        guard AXH.isSettable(el, kAXValueAttribute) else { return nil }
        let numeric = ["AXSlider", "AXIncrementor", "AXValueIndicator", "AXLevelIndicator"].contains(role)
        var wanted: Double?
        if numeric {
            let lo = (AXH.get(el, kAXMinValueAttribute) as? NSNumber)?.doubleValue
            let hi = (AXH.get(el, kAXMaxValueAttribute) as? NSNumber)?.doubleValue
            // Never a guess: a text that is no number would otherwise become 0 (a volume slider mutes) and be reported as set.
            guard let n = NumericValue.parse(value, min: lo, max: hi) else {
                let range = lo.flatMap { l in hi.map { " (from \(l) to \($0))" } } ?? ""
                throw MacCtlError(ErrorCode.invalidArgument, "'\(value)' is not a number for this \(role)\(range); give its value as a number")
            }
            wanted = n
        }
        let err = AXH.set(el, kAXValueAttribute, wanted.map { NSNumber(value: $0) } ?? (value as CFString))
        guard err == .success || err == .cannotComplete else { return nil }
        guard numeric || err == .cannotComplete || AXH.stringify(AXH.get(el, kAXValueAttribute)) == value else { return nil }
        var r = StepResult(action: "set_value", route: .ax, element: Engine.summary(c, el))
        // What the control holds now, when it is not what was asked (it keeps to its range and steps).
        if let wanted, let now = (AXH.get(el, kAXValueAttribute) as? NSNumber)?.doubleValue, abs(now - wanted) > 1e-9 {
            r.note = "the control now holds \(AXH.stringify(AXH.get(el, kAXValueAttribute)) ?? String(now))"
        }
        return r
    }

    private static func onPage(_ el: AXUIElement) -> Bool { ancestor(el, role: "AXWebArea", maxUp: 256) != nil }

    /// Whether what is written through accessibility, by macctl or by the driver, gets out of the field. On a page, only
    /// Chromium hands it over; WebKit writes it without the page hearing of it (a form that listens for input would take
    /// the field for empty). A field that is on no page is the app's own.
    private static func hears(_ el: AXUIElement, _ c: Engine.Ctx) -> Bool { WebPage.isChromium(c.app.bundleIdentifier) || !onPage(el) }

    /// What a field reads; some with nothing in them have no value at all.
    private static func text(of el: AXUIElement) -> String? {
        let (value, err) = AXH.copy(el, kAXValueAttribute)
        return err == .noValue ? "" : AXH.stringify(value)
    }

    /// Writes in an ordinary field: a page's as a person types it (typeOnPage), an app's by the quickest way that gets to
    /// it. What was sent and cannot be told to have landed is never sent again another way.
    private static func write(_ text: String, into el: AXUIElement?, _ c: Engine.Ctx, fg: Bool, replace: Bool, action: String) async throws -> StepResult {
        guard let el else { return try await typeKeys(text, into: nil, c, fg: fg, replace: replace, action: action) }
        let page = onPage(el)
        if page, let typed = try await typeOnPage(text, into: el, c, fg: fg, replace: replace, action: action) { return typed }
        if !fg, !page, c.make == .native, let written = try insert(text, into: el, c, replace: replace, action: action) { return written }
        if !fg, hears(el, c), let point = Engine.center(el), let window = Engine.surface(c, of: el) {
            let before = Self.text(of: el)
            do {
                if let delivery = try await tryCua({ try await Cua.text(text, at: point, replace: replace, window: window, element: el) }) {
                    var r = delivered(action, delivery, element: Engine.summary(c, el))
                    if !r.seen {
                        let (now, still) = settled(el, from: before, by: text, replace: replace)
                        r.missed = still
                        if still { r.note = unchanged } else if c.make == .native { r.seen = now != nil } else { r.note = echo }
                    }
                    return r
                }
            } catch let e as MacCtlError where e.code == ErrorCode.cuaRefused && shouldForegroundRecover(explicitFg: fg) {
                if let typed = try await typeOnPage(text, into: el, c, fg: fg, recovered: true, replace: replace, action: action) { return typed }
                return try await typeKeys(text, into: el, c, fg: fg, recovered: true, replace: replace, action: action)
            }
        }
        return try await typeKeys(text, into: el, c, fg: fg, replace: replace, action: action)
    }

    private static let echo = "not confirmed: this app can show here a text it has not taken. A picture of its window tells; foreground: true types it"
    private static let unchanged = "its field still reads as it did; look before writing it again"

    /// Through accessibility, with the app where it is: at once, however long the text (a line break is a character of it
    /// here, not a Return). Only into the field that holds the app's focus: any other reads back as written and the app
    /// never hears of it. Nil: nothing was written.
    private static func insert(_ text: String, into el: AXUIElement, _ c: Engine.Ctx, replace: Bool, action: String) throws -> StepResult? {
        let attribute = replace ? kAXValueAttribute : kAXSelectedTextAttribute
        guard AXH.isSettable(el, attribute), takesFocus(el, c) else { return nil }
        try Cua.checkCancellation()
        let before = Self.text(of: el)
        let err = AXH.set(el, attribute, text as CFString)
        guard err == .success || err == .cannotComplete else { return nil }
        // An app may show it a moment later: writing it again by another way would put it there twice.
        let shown = text.isEmpty && !replace || Apps.wait(timeout: err == .success ? 0.3 : 3, interval: 0.01) {
            let now = Self.text(of: el)
            return replace ? now == text : now != before
        }
        let now = Self.text(of: el)
        if !shown, now == before, before != nil, err == .success { return nil }
        var r = StepResult(action: action, route: .ax, element: Engine.summary(c, el), seen: shown)
        if !shown {
            r.missed = before != nil && now == before
            r.note = r.missed ? unchanged : "the field took something else than what was written; read it"
        }
        return r
    }

    /// Gives a field the app's focus, in its own window, which is where the app's keys go: made the main one without
    /// bringing the app forward, unless she is in it. An app behind may say nothing of its focus; the field itself says
    /// then whether it holds it.
    private static func takesFocus(_ el: AXUIElement, _ c: Engine.Ctx, fg: Bool = false) -> Bool {
        takesFocus(el, c, fg: fg) { Engine.focused(c).map { CFEqual($0, el) } ?? (AXH.bool(AXH.get(el, kAXFocusedAttribute)) == true) }
    }

    private static func takesFocus(_ el: AXUIElement, _ c: Engine.Ctx, fg: Bool = false, holds: () -> Bool) -> Bool {
        if let win = AXH.element(AXH.get(el, kAXWindowAttribute)), AXH.bool(AXH.get(win, kAXMainAttribute)) != true {
            if Apps.frontmost()?.processIdentifier == c.pid, !Engine.routeAllowed(.foreground, explicit: fg) { return false }
            AXH.set(win, kAXMainAttribute, kCFBooleanTrue)
            guard Apps.wait(timeout: 1, interval: 0.02, { AXH.bool(AXH.get(win, kAXMainAttribute)) == true }) else { return false }
        }
        if holds() { return true }
        AXH.set(el, kAXFocusedAttribute, kCFBooleanTrue)
        return Apps.wait(timeout: 0.5, interval: 0.02, holds)
    }

    /// A page's field gets the text as a person types it (text that appears at once reads as pasted, and the page raises
    /// its guard): a key at a time at a typing pace, with macctl's own keys (the driver's typing writes some of it at once
    /// through accessibility). To replace, what is there is selected first. A line break is never a bare Return (a chat
    /// would send what is written so far): Shift+Return in a field of several lines, a space in a field of one. Chromium
    /// drops keys sent to a window behind, so there it is typed in front, only while she is away or when asked. Nil:
    /// nothing was sent (the caller writes it another way).
    private static func typeOnPage(_ text: String, into el: AXUIElement, _ c: Engine.Ctx, fg: Bool, recovered: Bool = false, replace: Bool, action: String) async throws -> StepResult? {
        guard !text.isEmpty, let win = AXH.element(AXH.get(el, kAXWindowAttribute)) else { return nil }
        let chromium = WebPage.isChromium(c.app.bundleIdentifier)
        let front = fg || recovered || (chromium && Engine.routeAllowed(.foreground, explicit: false))
        if chromium, !front { return nil }
        guard takesFocus(el, c, fg: fg) else { return nil }
        let before = Self.text(of: el)
        var selected = !replace || before?.isEmpty == true
        if !selected, let length = before?.utf16.count {
            var range = CFRange(location: 0, length: length)
            if let all = AXValueCreate(.cfRange, &range) { AXH.set(el, kAXSelectedTextRangeAttribute, all) }
            selected = Apps.wait(timeout: 0.3, interval: 0.02) { AXH.stringify(AXH.get(el, kAXSelectedTextRangeAttribute)) == "0+\(length)" }
        }
        let severalLines = AXH.string(AXH.get(el, kAXRoleAttribute)) == "AXTextArea"
        let pace = AgentText.pace(text)
        let route = try await typeRuns(AgentText.lines(text), c, fg: fg, recovered: front && !fg, window: win, selectAll: !selected, pace: pace) {
            if severalLines { try Input.press(KeyCombo(modifiers: .shift, key: .keyCode(36))) } else { Input.type(" ", chunk: 1, delayMs: pace) }
        }
        return typed(action, route, text, into: el, from: before, replace: replace, c)
    }

    /// Typed key by key into the field, once it holds the app's focus, or into whatever does.
    private static func typeKeys(_ text: String, into el: AXUIElement?, _ c: Engine.Ctx, fg: Bool, recovered: Bool = false, replace: Bool, action: String) async throws -> StepResult {
        if let el { try requireKeysReach(el, c) }
        let before = el.flatMap(Self.text)
        let route = try await typeRuns([text], c, fg: fg, recovered: recovered, window: windowFor(el, c), selectAll: replace, pace: 3)
        return typed(action, route, text, into: el, from: before, replace: replace, c)
    }

    /// What came of the keys typed for a field, read only in it: some may have landed elsewhere, so they are never typed
    /// again to make sure.
    private static func typed(_ action: String, _ route: InputRoute, _ text: String, into el: AXUIElement?, from before: String?, replace: Bool, _ c: Engine.Ctx) -> StepResult {
        guard let el else { return StepResult(action: action, route: route) }
        let (now, still) = settled(el, from: before, by: text, replace: replace)
        let beside = replace && AgentText.beside(text, before, gives: now), readable = before != nil && now != nil
        return StepResult(action: action, route: route, element: Engine.summary(c, el),
                          note: AgentText.typingNote(still: still, beside: beside, readable: readable, background: route == .pid),
                          seen: readable && !still && !beside, missed: still || beside)
    }

    /// What a field reads once a text written in it has had time to show, and whether it is `still` what it read before.
    /// A page takes a moment, and the focus is not to go to the next field while keys for this one are on their way. Not
    /// told of what is no text field (a cell's text is in an editor of its own until it is left), nor after a line break,
    /// which may have sent the text and left the field as it was.
    private static func settled(_ el: AXUIElement, from before: String?, by text: String, replace: Bool) -> (now: String?, still: Bool) {
        guard let before, !text.isEmpty, AXH.string(AXH.get(el, kAXRoleAttribute)).map(textRoles.contains) == true else { return (Self.text(of: el), false) }
        let breaks = text.contains(where: \.isNewline)
        var now: String? = before, moved: TimeInterval?
        Apps.wait(timeout: breaks ? 0.4 : 0.8, interval: 0.02) {
            let next = Self.text(of: el)
            if next != now { (now, moved) = (next, Presence.now) }
            if replace ? now == text : now?.count == before.count + text.count { return true }
            // It writes it its own way: done when it stops changing.
            return moved.map { Presence.now - $0 > 0.15 } == true
        }
        return (now, moved == nil && !breaks && !(replace && before == text))
    }

    /// Keys for a text, with the app in front only once for all of it when it is typed there. Between two short runs her
    /// stop ends it, and so does her coming back to a Mac where the app was brought in front for it: how far it got is said.
    private static func typeRuns(_ lines: [String], _ c: Engine.Ctx, fg: Bool, recovered: Bool, window: AXUIElement?, selectAll: Bool, pace: Int,
                                 lineBreak: () throws -> Void = {}) async throws -> InputRoute {
        let total = lines.reduce(lines.count - 1) { $0 + $1.count }
        // Keys sent before the text itself.
        var lead = 0
        func check() throws {
            let sent = Input.keysSent - lead
            func stopped(_ why: String) -> MacCtlError {
                MacCtlError(ErrorCode.actionFailed, "typing stopped after \(sent) of \(total) characters: \(why); read the field before going on (do not type it all again)")
            }
            if Input.frontLost { throw stopped("another app came to the front") }
            do { try Cua.checkCancellation() } catch { if sent == 0 { throw error }; throw stopped("she stopped it") }
            if CuaFailure.shouldStopRecoveredTyping(explicitFg: fg, foreground: recovered, sent: sent, userActive: !Engine.routeAllowed(.foreground, explicit: false)) {
                throw stopped("she came back to the Mac")
            }
        }
        return try await keyboard(c, fg: fg, recovered: recovered, window: window, own: true) {
            if selectAll {
                try Input.press(KeyCombo(modifiers: .command, key: .character("a")))
                Input.pause(30)
                if total == 0 { Input.pressKeyCode(51) }
            }
            lead = Input.keysSent
            for (n, line) in lines.enumerated() {
                if n > 0 { try check(); try lineBreak() }
                var rest = Substring(line)
                while !rest.isEmpty {
                    try check()
                    let run = String(rest.prefix(24))
                    rest = rest.dropFirst(run.count)
                    Input.type(run, chunk: 1, delayMs: pace)
                }
            }
            if Input.frontLost { try check() }
        }
    }

    /// A secret typed key by key into its password field (SecretTyping: the focus before each character, the field
    /// one longer after each). None is sent until the field holds the focus and, when it is to be replaced, reads
    /// empty: emptied through accessibility, else by keys that carry nothing of the secret. With nothing sent the
    /// step is refused like a page that changed; otherwise the error says how far it got (`info`): how many
    /// characters had been sent and how many of them the field is known to hold, for the server to say what may have
    /// gone elsewhere.
    static func typeSecret(_ value: String, into el: AXUIElement, _ s: Req, _ c: Engine.Ctx, fg: Bool, replace: Bool) async throws -> InputRoute {
        let front = fg && Engine.routeAllowed(.foreground, explicit: true)
        let targetWin = windowFor(el, c)
        func held() -> Bool { (try? Engine.requirePage(el, s, c)) != nil && Engine.holdsKeys(el, c, front: front, strict: s.string("pageOrigin") != nil) }
        func length() -> Int? { AXH.stringify(AXH.get(el, kAXValueAttribute))?.count }
        let characters = value.map { String($0) }
        var stop: SecretTyping.Stop?
        AXH.set(el, kAXFocusedAttribute, kCFBooleanTrue)
        // Each character waits for the field to hold the focus (held), and says how far it got: that is the report.
        let route = try await keyboard(c, fg: fg, window: targetWin, own: true) {
            // Re-assert focus once inside the target window context before sending any character.
            if !held() {
                if let win = targetWin, AXH.bool(AXH.get(win, kAXMainAttribute)) != true, front || Apps.frontmost()?.processIdentifier != c.pid {
                    AXH.set(win, kAXMainAttribute, kCFBooleanTrue)
                }
                AXH.set(el, kAXFocusedAttribute, kCFBooleanTrue)
            }
            if !Apps.wait(timeout: 0.45, interval: 0.02, held) {
                // One safe AX focus retry after the window settles — never types until `held()` passes.
                AXH.set(el, kAXFocusedAttribute, kCFBooleanTrue)
                guard Apps.wait(timeout: 0.35, interval: 0.02, held) else {
                    stop = SecretTyping.Stop(reason: "the password field did not take the focus", sent: 0, landed: nil, focused: false)
                    return
                }
            }
            var base = length()
            if replace, base != 0 {
                if AXH.isSettable(el, kAXValueAttribute) { AXH.set(el, kAXValueAttribute, "" as CFString) }
                if base == nil || !Apps.wait(timeout: 0.3, interval: 0.02, { length() == 0 }) {
                    try Input.press(KeyCombo(modifiers: .command, key: .character("a")))
                    Input.pause(30)
                    Input.pressKeyCode(51)
                }
                if base != nil {
                    guard Apps.wait(timeout: 0.6, interval: 0.02, { length() == 0 }) else {
                        stop = SecretTyping.Stop(reason: "the password field could not be emptied", sent: 0, landed: nil, focused: held())
                        return
                    }
                    base = 0
                }
            }
            stop = SecretTyping.send(characters, base: base, holds: held,
                                     key: { Input.type($0, chunk: 1, delayMs: base == nil ? 2 : 0) },
                                     holding: { counts in Apps.wait(timeout: 1.5, interval: 0.004) { length().map(counts.contains) == true } },
                                     cancelled: { Flags.shared.abortRequested })
        }
        guard let stop else { return route }
        guard stop.sent > 0 else { throw MacCtlError(ErrorCode.pageChanged, "\(stop.reason); nothing was typed") }
        throw MacCtlError(ErrorCode.secretInterrupted, "\(stop.reason) after \(stop.sent) of \(characters.count) characters had been typed",
                          info: ["sent": .int(stop.sent), "of": .int(characters.count), "landed": .from(stop.landed), "focused": .bool(stop.focused)])
    }

    /// A secret written to a password field through accessibility alone. The field reads back as bullets, never as
    /// its text, so the write is known by its length: the field is emptied first, then holds as many characters as
    /// the secret. Chromium answers before the page has the value, hence the short waits. False when the value did
    /// not land: the field is left empty and the caller types it. Typing it as well after a write that did land
    /// would put the secret there twice, or send the keys to whatever holds the focus, which in a window that is not
    /// the key one is another field.
    static func setSecret(_ el: AXUIElement, _ value: String, _ s: Req, _ c: Engine.Ctx) throws -> Bool {
        func length() -> Int { AXH.stringify(AXH.get(el, kAXValueAttribute))?.count ?? 0 }
        func write(_ text: String) throws -> Bool {
            try Engine.requirePage(el, s, c)
            let err = AXH.set(el, kAXValueAttribute, text as CFString)
            guard err == .success || err == .cannotComplete else { return false }
            return Apps.wait(timeout: 0.6, interval: 0.03) { length() == text.count }
        }
        if length() > 0, try !write("") { return false }
        if try value.isEmpty || write(value) { return true }
        _ = try write("")
        return false
    }

    /// A secret at the caret of a password field through accessibility alone, known by its length as in setSecret.
    private static func insertSecret(_ text: String, into el: AXUIElement, _ c: Engine.Ctx) -> Bool {
        func length() -> Int? { Self.text(of: el)?.count }
        guard hears(el, c), AXH.isSettable(el, kAXSelectedTextAttribute), takesFocus(el, c), let before = length() else { return false }
        let err = AXH.set(el, kAXSelectedTextAttribute, text as CFString)
        return (err == .success || err == .cannotComplete) && Apps.wait(timeout: 0.6, interval: 0.03) { length() != before }
    }

    static func typeText(_ s: Req, _ c: Engine.Ctx, _ fg: Bool) async throws -> StepResult {
        let text = s.string("text") ?? ""
        let target = try Engine.element(c, s) ?? Engine.focused(c)
        try Engine.refuseSecure(target, marked: s.bool("secret") == true)
        cursor(target.flatMap(Engine.center), c, of: target)
        // Into a password field (only a step Faro marked gets this far): hers alone from here on, as in setValue.
        if let password = target.flatMap({ Engine.isPassword($0) ? $0 : nil }) {
            try PrivateInput.shared.markSecret(password, pid: c.pid)
            let route = insertSecret(text, into: password, c) ? .ax : try await typeSecret(text, into: password, s, c, fg: fg, replace: false)
            return StepResult(action: "type", route: route, element: Engine.summary(c, password))
        }
        return try await write(text, into: target, c, fg: fg, replace: false, action: "type")
    }

    static func selectText(_ s: Req, _ c: Engine.Ctx) throws -> StepResult {
        guard let el = try Engine.element(c, s) else { throw MacCtlError(ErrorCode.usage, "select_text needs 'element'") }
        // A secret Faro wrote is not read (AXH.fetch shows its field as private input): finding a text in it would read it.
        if PrivateInput.shared.inSecret(el) { throw takingSecret() }
        let needle = try s.requireString("text")
        guard let value = AXH.stringify(AXH.get(el, kAXValueAttribute)) else {
            throw MacCtlError(ErrorCode.actionFailed, "the element has no text value to select in")
        }
        guard let range = TextFind.range(of: needle, in: value, prefix: s.string("prefix"), suffix: s.string("suffix")) else {
            throw MacCtlError(ErrorCode.actionFailed, "'\(needle)' is not in that element's text")
        }
        var r: CFRange
        switch (s.string("selection") ?? "text").lowercased() {
        case "cursor_before": r = CFRange(location: range.location, length: 0)
        case "cursor_after": r = CFRange(location: range.location + range.length, length: 0)
        default: r = CFRange(location: range.location, length: range.length)
        }
        cursor(Engine.center(el), c, of: el)
        let there = takesFocus(el, c)
        guard let v = AXValueCreate(.cfRange, &r), AXH.set(el, kAXSelectedTextRangeAttribute, v) == .success else {
            throw MacCtlError(ErrorCode.actionFailed, "the app did not accept the selection")
        }
        return StepResult(action: "select_text", route: .ax, element: Engine.summary(c, el), note: there ? nil : elsewhere, missed: !there)
    }

    static func paste(_ s: Req, _ c: Engine.Ctx, _ fg: Bool) async throws -> StepResult {
        let text = s.string("text") ?? ""
        let format = (s.string("format") ?? "text").lowercased()
        let secret = s.bool("secret") == true
        let named = try Engine.element(c, s)
        let target = named ?? Engine.focused(c)
        try Engine.refuseSecure(target, marked: secret)
        let password = target.map(Engine.isPassword) == true
        // Paste lands wherever the app's focus is: in a named element only once it holds it (or the app does not say
        // where its focus is), as with set_value, type and key.
        if let named { try requireKeysReach(named, c) }
        if let target, password { try PrivateInput.shared.markSecret(target, pid: c.pid) }
        cursor(target.flatMap(Engine.center), c, of: target)
        let before = target.flatMap { AXH.stringify(AXH.get($0, kAXValueAttribute)) }
        let pb = NSPasteboard.general
        let ours = Clipboard.lend(pb, text: text, html: format == "html", concealed: secret || password)
        var uncertain = false
        defer {
            // Her clipboard comes back once the app has taken Faro's text: the field shows it, or a while has passed.
            let hold = PasteGuard.hold(uncertain: uncertain)
            if let target, before != nil {
                _ = Apps.wait(timeout: hold.wait, interval: 0.05) { AXH.stringify(AXH.get(target, kAXValueAttribute)) != before }
                Apps.pause(0.1)
            } else {
                Apps.pause(hold.fixed)
            }
            Clipboard.giveBack(pb, ifStill: ours)
        }
        let combo = KeyCombo(modifiers: .command, key: .character("v"))
        if let item = Shortcuts.find(c, combo) {
            let err = AXH.perform(item, kAXPressAction)
            if PasteGuard.menuDelivered(err.rawValue) {
                // A late answer is a paste still running: pressing cmd+V too would paste twice (her clipboard, the second time).
                uncertain = err != .success
                return StepResult(action: "paste", route: .ax, element: target.map { Engine.summary(c, $0) })
            }
        }
        let route = try await keyboard(c, fg: fg) { try Input.press(combo) }
        return StepResult(action: "paste", route: route, element: target.map { Engine.summary(c, $0) })
    }

    // MARK: Keys

    static func key(_ s: Req, _ c: Engine.Ctx, _ fg: Bool) async throws -> StepResult {
        let comboStr = try s.requireString("key")
        let combo = try KeyCombo.parse(comboStr)
        _ = try Input.resolve(combo)
        let times = min(50, max(1, s.int("repeat") ?? 1))
        let named = try Engine.element(c, s)
        if let named { try requireKeysReach(named, c) }
        // A character typed into a password field is typing a password.
        if combo.modifiers.subtracting(.shift).isEmpty, case .character = combo.key { try Engine.refuseSecure(Engine.focused(c)) }
        // Copy takes what holds the focus, read after the step's element took it (naming a field's group or window
        // leaves it in the field), not all the step's element holds.
        if copiesText(combo), named.map(PrivateInput.shared.inSecret) == true || PrivateInput.shared.secretFocused(pid: c.pid, focus: Engine.focused(c)) {
            throw takingSecret()
        }
        var cuaKeyFailure: MacCtlError?
        let holder = named ?? Engine.focused(c)
        cursor(holder.flatMap(Engine.center), c, of: holder)
        if !fg, times == 1, let holder, let window = Engine.surface(c, of: holder) {
            do {
                if let delivery = try await tryCua({ try await Cua.key(combo, window: window) }) {
                    return delivered("key", delivery)
                }
            } catch let e as MacCtlError where e.code == ErrorCode.cuaRefused {
                cuaKeyFailure = e
            }
        }
        // Shortcuts that belong to a menu item are pressed through accessibility, with the app in the background. One
        // the app answers late has acted (as in Act.click): pressing it again by keys would do it twice.
        if times == 1, !combo.modifiers.isEmpty, let item = Shortcuts.find(c, combo) {
            let err = AXH.perform(item, kAXPressAction)
            if PasteGuard.menuDelivered(err.rawValue) {
                return StepResult(action: "key", route: .ax, element: Engine.summary(c, item), note: "menu shortcut")
            }
        }
        let keyWin = windowFor(holder, c)
        if let cuaKeyFailure {
            if shouldForegroundRecover(explicitFg: fg) {
                let route = try await keyboard(c, fg: fg, recovered: true, window: keyWin) {
                    for i in 0..<times {
                        if Flags.shared.abortRequested || Input.frontLost { break }
                        try Input.press(combo)
                        if i < times - 1 { Input.pause(25) }
                    }
                }
                return StepResult(action: "key", route: route, note: "\(comboStr) (recovered in foreground after cua refusal)")
            }
            throw cuaKeyFailure
        }
        let route = try await keyboard(c, fg: fg, window: keyWin) {
            for i in 0..<times {
                if Flags.shared.abortRequested || Input.frontLost { break }
                try Input.press(combo)
                if i < times - 1 { Input.pause(25) }
            }
        }
        return StepResult(action: "key", route: route, note: comboStr)
    }

    /// Whether keys sent to the app now reach this element: it holds the app's focus, or sits inside or holds what
    /// does. Nil when neither the app nor the element says where the focus is (then the keys go as they always did).
    static func keysReach(_ el: AXUIElement, _ c: Engine.Ctx) -> Bool? {
        if AXH.bool(AXH.get(el, kAXFocusedAttribute)) == true { return true }
        guard let focus = Engine.focused(c) else { return nil }
        if CFEqual(focus, el) { return true }
        func inside(_ inner: AXUIElement, _ outer: AXUIElement) -> Bool {
            var node = AXH.element(AXH.get(inner, kAXParentAttribute))
            for _ in 0..<6 {
                guard let n = node else { return false }
                if CFEqual(n, outer) { return true }
                node = AXH.element(AXH.get(n, kAXParentAttribute))
            }
            return false
        }
        return inside(focus, el) || inside(el, focus)
    }

    /// Keys for a named element go only once it holds the focus: the app's focus elsewhere (her document in its main
    /// window, another field) would get them instead. Nothing is sent when it does not take it.
    static func requireKeysReach(_ el: AXUIElement, _ c: Engine.Ctx) throws {
        // One that has it, or has what does, keeps its caret and its selection.
        if AXH.bool(AXH.get(el, kAXFocusedAttribute)) == true || Engine.focused(c).map({ AXH.within($0, el) }) == true { return }
        for _ in 0..<2 {
            AXH.set(el, kAXFocusedAttribute, kCFBooleanTrue)
            if Apps.wait(timeout: 0.35, interval: 0.02, { keysReach(el, c) != false }) { return }
        }
        throw MacCtlError(ErrorCode.actionFailed, "the element did not take the focus, so nothing was sent (another element of the app holds it); click the element first, or use foreground: true")
    }

    /// The keys of a step sent with the app in front stopped because another app came to the front.
    static func frontTaken() -> MacCtlError {
        MacCtlError(ErrorCode.actionFailed, "the keys stopped after \(Input.keysSent): another app came to the front while they were sent with this app in front (the person is using the Mac); read the field before going on (do not send it all again)")
    }

    /// cmd+C and cmd+X: they take the focused field's text to the clipboard.
    static func copiesText(_ combo: KeyCombo) -> Bool {
        guard combo.modifiers == .command, case .character(let ch) = combo.key else { return false }
        return ch == "c" || ch == "x" || ch == "C" || ch == "X"
    }

    /// A field holding a password Faro wrote for her (PrivateInput.inSecret) keeps its text: its reads and pictures
    /// already leave it out, and copying, cutting or searching it would read it. What she typed herself is not held
    /// back here.
    static func takingSecret() -> MacCtlError {
        MacCtlError(ErrorCode.privateField, "that field holds a password Faro wrote for her (the step's element, or the one with the focus): its text is not copied, cut or searched; she can do it from the live view")
    }

    /// The titles this app gives Copy and Cut: its menu bar's cmd+C and cmd+X items.
    static func copyTitles(_ c: Engine.Ctx) -> [String] {
        ["c", "x"].compactMap { Shortcuts.find(c, KeyCombo(modifiers: .command, key: .character(Character($0)))) }
            .compactMap { AXH.string(AXH.get($0, kAXTitleAttribute)) }
    }

    /// Copy or Cut pressed in a menu (a context menu opened on the field takes the same way as the menu bar's) while
    /// the app's focus is in a secret Faro wrote, or from that field's own menu.
    static func refuseCopyItem(_ item: AXUIElement, _ c: Engine.Ctx) throws {
        guard PrivateInput.shared.anySecret(pid: c.pid), AXH.string(AXH.get(item, kAXRoleAttribute)) == "AXMenuItem" else { return }
        let (v, _) = AXH.multi(item, ["AXMenuItemCmdChar", "AXMenuItemCmdModifiers", "AXTitle"])
        guard CopyItem.takesText(char: AXH.string(v[0]), modifiers: (v[1] as? NSNumber)?.intValue, title: AXH.string(v[2]), copyTitles: copyTitles(c)) else { return }
        if PrivateInput.shared.inSecret(item) || PrivateInput.shared.secretFocused(pid: c.pid, focus: Engine.focused(c), item: item) { throw takingSecret() }
    }

    private static func windowFor(_ el: AXUIElement?, _ c: Engine.Ctx) -> AXUIElement? {
        el.flatMap(AXH.window) ?? Engine.windowElement(c, at: el.flatMap(Engine.center))
    }

    /// Keyboard input to the app's process, or with the app in front when asked (or the Mac is idle). In front, the
    /// keys stop when another app takes the front: an error says how many went, unless the caller reads
    /// Input.frontLost itself (`own`).
    static func keyboard(
        _ c: Engine.Ctx,
        fg: Bool,
        recovered: Bool = false,
        window: AXUIElement? = nil,
        own: Bool = false,
        _ body: () throws -> Void
    ) async throws -> InputRoute {
        Input.gate = KeyGate()
        if (fg || recovered), Engine.routeAllowed(.foreground, explicit: fg) {
            try await Engine.inForeground(c, window: window ?? Engine.windowElement(c, at: nil), body)
            if Input.frontLost, !own { throw frontTaken() }
            return .foreground
        }
        try Engine.requireRoute(.pid, explicit: false)
        try Perm.requireEventPosting()
        try Input.toProcess(c.pid, body)
        return .pid
    }

    // MARK: Scroll and drag

    static func scroll(_ s: Req, _ c: Engine.Ctx, _ fg: Bool) async throws -> StepResult {
        let dir = (s.string("direction") ?? "down").lowercased()
        let pages = max(0.1, min(20, s.double("pages") ?? 1))
        let vertical = ["up", "down", "u", "d"].contains(dir)
        let sign: Double = ["down", "d", "right", "r"].contains(dir) ? 1 : -1
        var el = try Engine.element(c, s)
        var point = s.point()
        let pictured = try Engine.pictured(c, s)
        if el == nil, let p = point { el = Engine.hit(c, at: p, in: pictured) }
        let area = el.flatMap { ancestor($0, role: "AXScrollArea") }
        // The scroll bar's value, through accessibility.
        if let area {
            let bar = AXH.element(AXH.get(area, vertical ? kAXVerticalScrollBarAttribute : kAXHorizontalScrollBarAttribute))
            if let bar, AXH.isSettable(bar, kAXValueAttribute), let cur = (AXH.get(bar, kAXValueAttribute) as? NSNumber)?.doubleValue {
                let visible = AXH.frame(area)
                let content = AXH.children(area).compactMap(AXH.frame).max { ($0.width * $0.height) < ($1.width * $1.height) }
                var page = 0.2
                if let v = visible, let ct = content {
                    let total = vertical ? ct.height : ct.width
                    let shown = vertical ? v.height : v.width
                    if total > shown + 1 { page = Double(shown / (total - shown)) * 0.9 }
                }
                let next = max(0, min(1, cur + sign * page * pages))
                // At the end of this scroll area: a box inside the page under the point may still scroll (below).
                if next != cur, AXH.set(bar, kAXValueAttribute, NSNumber(value: next)) == .success {
                    cursor(Engine.center(area), c, of: area)
                    return StepResult(action: "scroll", route: .ax)
                }
            }
            point = point ?? Engine.center(area)
        }
        if point == nil, let e = el { point = Engine.center(e) }
        if point == nil, let w = try Engine.targetWindow(c, index: nil), let f = AXH.frame(w.el) { point = CGPoint(x: f.midX, y: f.midY) }
        guard let p = point else { throw MacCtlError(ErrorCode.usage, "scroll needs 'element' or 'x' and 'y'") }
        let on = area ?? el
        cursor(p, c, of: on)
        let px = Int((vertical ? 600 : 500) * pages * sign)
        let wheel = {
            Input.move(to: p)
            Input.scroll(dx: vertical ? 0 : px, dy: vertical ? px : 0, pixels: true)
        }
        if fg, Engine.routeAllowed(.foreground, explicit: true) { return try await inFront(c, "scroll", at: p, on: on, in: pictured, wheel) }
        let target = try receiver(c, at: p, of: on, in: pictured)
        // With the app behind: the wheel macctl posts to its process is ignored by many (Safari), and a page may scroll
        // in a box of its own (a chat thread) with no scroll bar to set. The driver sends a real wheel at the point:
        // about 0.7 of what scrolls there per page (the scroll area under the point, else the window), never more than
        // 400 points (a box smaller than it looks must not skip lines), in notches of about 90 points.
        if let target {
            let box = area.flatMap(AXH.frame)?.intersection(target.bounds) ?? target.bounds
            let span = Double(vertical ? box.height : box.width)
            let notches = Int((min(span * 0.7, 400) * pages / 90).rounded())
            let dirToken = vertical ? (sign > 0 ? "down" : "up") : (sign > 0 ? "right" : "left")
            do {
                if let d = try await tryCua({ try await Cua.scroll(at: p, direction: dirToken, notches: notches, window: target) }) {
                    return delivered("scroll", d)
                }
            } catch let e as MacCtlError where e.code == ErrorCode.cuaRefused && shouldForegroundRecover(explicitFg: fg) {
                return try await inFront(c, "scroll", at: p, on: on, in: pictured, note: recovered, wheel)
            }
        }
        try Engine.requireRoute(.pid, explicit: false)
        try Perm.requireEventPosting()
        try Cua.checkCancellation()
        Input.preservingPointer { Input.toProcess(c.pid, window: target?.id, wheel) }
        return StepResult(action: "scroll", route: .pid)
    }

    /// Moves what shows in a scroll area by so many points, through its bars: no event, and in any window. False when
    /// it has none to move.
    static func move(_ area: AXUIElement, dx: Double, dy: Double) -> Bool {
        guard let shown = AXH.frame(area) else { return false }
        let content = AXH.children(area).compactMap(AXH.frame).max { ($0.width * $0.height) < ($1.width * $1.height) }
        var moved = false
        for (delta, bar, visible, total) in [(dy, kAXVerticalScrollBarAttribute, shown.height, content?.height ?? 0), (dx, kAXHorizontalScrollBarAttribute, shown.width, content?.width ?? 0)] where delta != 0 {
            guard let el = AXH.element(AXH.get(area, bar)), AXH.isSettable(el, kAXValueAttribute),
                  let current = (AXH.get(el, kAXValueAttribute) as? NSNumber)?.doubleValue, total > visible + 1 else { continue }
            let next = max(0, min(1, current + delta / Double(total - visible)))
            if next == current || AXH.set(el, kAXValueAttribute, NSNumber(value: next)) == .success { moved = true }
        }
        return moved
    }

    static func ancestor(_ el: AXUIElement, role: String, maxUp: Int = 8) -> AXUIElement? {
        var cur: AXUIElement? = el
        for _ in 0...maxUp {
            guard let e = cur else { return nil }
            if AXH.string(AXH.get(e, kAXRoleAttribute)) == role { return e }
            cur = AXH.element(AXH.get(e, kAXParentAttribute))
        }
        return nil
    }

    static func drag(_ s: Req, _ c: Engine.Ctx, _ fg: Bool) async throws -> StepResult {
        guard let a = s.point("from_x", "from_y"), let b = s.point("to_x", "to_y") else {
            throw MacCtlError(ErrorCode.usage, "drag needs from_x, from_y, to_x, to_y")
        }
        let pictured = try Engine.pictured(c, s)
        cursor(a, c)
        func drag() throws {
            guard Input.preservingPointer({ Input.drag(from: a, to: b) }) else {
                throw MacCtlError(ErrorCode.cancelled, "the person stopped the agent; what was being dragged was let go where it was")
            }
        }
        if fg, Engine.routeAllowed(.foreground, explicit: true) {
            try await Engine.inForeground(c) {
                try Safety.checkPoint(a, action: "drag", targetPID: c.pid)
                try Safety.checkPoint(b, action: "drag", targetPID: c.pid)
                try drag()
            }
            cursor(b, c)
            return StepResult(action: "drag", route: .foreground)
        }
        try Engine.requireRoute(.pid, explicit: false)
        try Perm.requireEventPosting()
        try Input.toProcess(c.pid, window: (pictured ?? Engine.window(c, at: a))?.id, drag)
        cursor(b, c)
        return StepResult(action: "drag", route: .pid, note: "dragging inside a background app works for most content; moving windows or Finder drags may need foreground: true")
    }
}

/// A failure in the middle of a batch: what was done before it.
struct StepError: Error {
    var index: Int
    var action: String
    var done: [JSON]
    var error: MacCtlError
}

// MARK: - Menu shortcuts

@MainActor
enum Shortcuts {
    /// The menu item whose key equivalent is `combo` (cached for 30 s per app).
    static func find(_ c: Engine.Ctx, _ combo: KeyCombo) -> AXUIElement? {
        guard case .character(let ch) = combo.key else { return nil }
        let wanted = String(ch).uppercased()
        // kAXMenuItemModifier*: shift 1, option 2, control 4, no-command 8.
        var mods = 0
        if combo.modifiers.contains(.shift) { mods |= 1 }
        if combo.modifiers.contains(.option) { mods |= 2 }
        if combo.modifiers.contains(.control) { mods |= 4 }
        if !combo.modifiers.contains(.command) { mods |= 8 }
        let items = list(c)
        return items.first { $0.char == wanted && $0.mods == mods }?.el
    }

    static func list(_ c: Engine.Ctx) -> [(char: String, mods: Int, el: AXUIElement)] {
        if let cached = c.reg.shortcuts, Date().timeIntervalSince(cached.at) < 30 { return cached.items }
        var out: [(String, Int, AXUIElement)] = []
        guard let bar = AXH.element(AXH.get(c.appEl, kAXMenuBarAttribute)) else { return [] }
        let deadline = Date().addingTimeInterval(1.5)
        func walk(_ el: AXUIElement, _ depth: Int) {
            guard depth < 4, Date() < deadline else { return }
            for k in AXH.children(el) {
                let (v, _) = AXH.multi(k, ["AXRole", "AXMenuItemCmdChar", "AXMenuItemCmdModifiers", "AXEnabled"])
                let role = AXH.string(v[0])
                if role == "AXMenuItem", let ch = TextUtil.nonEmpty(AXH.string(v[1])), AXH.bool(v[3]) != false {
                    out.append((ch.uppercased(), (v[2] as? NSNumber)?.intValue ?? 0, k))
                }
                if role == "AXMenu" || role == "AXMenuBarItem" || role == "AXMenuItem" { walk(k, depth + 1) }
            }
        }
        walk(bar, 0)
        c.reg.shortcuts = (Date(), out)
        return out
    }
}

// MARK: - Clipboard

enum Clipboard {
    typealias Saved = [[NSPasteboard.PasteboardType: Data]]

    /// A paste in flight: her clipboard, and the change count of the text Faro put in its place.
    private static let lock = NSLock()
    private static var lent: (saved: Saved, ours: Int)?
    private static var termSource: DispatchSourceSignal?

    /// Faro's text on her clipboard for one paste, in place of hers (kept to give back). Marked as passing (concealed
    /// too, for a secret), so clipboard-history apps do not keep it, and for this Mac only: never offered to her other
    /// devices. Returns its change count.
    static func lend(_ pb: NSPasteboard, text: String, html: Bool, concealed: Bool) -> Int {
        let saved = save(pb)
        _ = pb.prepareForNewContents(with: .currentHostOnly)
        let item = NSPasteboardItem()
        if html {
            item.setString(text, forType: .html)
            item.setString(text.replacingOccurrences(of: "<[^>]+>", with: "", options: .regularExpression), forType: .string)
        } else {
            item.setString(text, forType: .string)
        }
        for marker in PasteGuard.markers(concealed: concealed) { item.setData(Data(), forType: NSPasteboard.PasteboardType(marker)) }
        pb.writeObjects([item])
        let ours = pb.changeCount
        lock.lock(); lent = (saved, ours); lock.unlock()
        return ours
    }

    /// Her clipboard back, unless something else was copied since Faro's text went there (that copy is hers).
    static func giveBack(_ pb: NSPasteboard, ifStill ours: Int) {
        lock.lock(); let l = lent; lent = nil; lock.unlock()
        guard let l, PasteGuard.mayRestore(changeCount: pb.changeCount, ours: ours) else { return }
        restore(pb, l.saved)
    }

    /// The server ends the helper with SIGTERM, also in the middle of a step (her mode changed): a paste in flight
    /// still gives her clipboard back first. The process ends within two seconds whatever the clipboard does (the
    /// alarm), and a program it starts gets the usual SIGTERM (a handler, unlike an ignored signal, is not inherited).
    static func giveBackOnTerm() {
        signal(SIGTERM) { _ in alarm(2) }
        let source = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .global())
        source.setEventHandler {
            giveBackNow()
            _exit(143)
        }
        source.resume()
        termSource = source
    }

    /// Her clipboard back if a paste in flight has it lent (and nothing was copied since). From any thread: the SIGTERM
    /// handler, and the reader when the server's pipe closes (the server died or quit in the middle of a paste).
    static func giveBackNow() {
        lock.lock(); let l = lent; lent = nil; lock.unlock()
        if let l, PasteGuard.mayRestore(changeCount: NSPasteboard.general.changeCount, ours: l.ours) { restore(NSPasteboard.general, l.saved) }
    }

    static func save(_ pb: NSPasteboard) -> Saved {
        (pb.pasteboardItems ?? []).map { item in
            var d: [NSPasteboard.PasteboardType: Data] = [:]
            for t in item.types { if let data = item.data(forType: t) { d[t] = data } }
            return d
        }
    }

    static func restore(_ pb: NSPasteboard, _ saved: Saved) {
        pb.clearContents()
        let items: [NSPasteboardItem] = saved.map { d in
            let item = NSPasteboardItem()
            for (t, data) in d { item.setData(data, forType: t) }
            return item
        }
        if !items.isEmpty { pb.writeObjects(items) }
    }
}
