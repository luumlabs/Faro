import AppKit
import ApplicationServices
import MacCtlCore

/*
 * Faro beside her, in the panel she calls with a key: the one light that points at a control of the app she has in
 * front, and what the helper notices of her meanwhile. What she writes, or what a control holds, never leaves this
 * process: only which window her hands are on, and that she has done what the light showed.
 *
 *   companion {op: "watch", conversationId, window, x, y}   the panel is open on that chat; its window, and where in it its lighthouse is
 *   companion {op: "unwatch"} | {op: "clear"}               it closed | the light goes out
 *   companion {op: "pointer"}                               where hers is
 *   companion {op: "mark", why: "press" | "show", pid, windowId, element, mark | x, y}   →  {mark, at} once the light is on it
 *   event companion {touch: true, pid, windowId}            her hands on a window
 *   event companion {mark, pressed: true | false}           she has done what it showed | it is not there any more
 */
@MainActor
enum Light {
    /// The chat the panel is on, while it is open.
    private static var chat: String?
    private static var panel: (window: CGWindowID, lamp: CGPoint)?
    private static var monitor: Any?
    private static var run: LightRun?
    private static var stage: (panel: OverlayPanel, drawing: LightDrawing, display: CGRect)?
    private static var touched: (window: CGWindowID, at: Double)?
    /// Which mark is the last one asked for: an older one that is still being looked for is not lit any more.
    private static var number = 0

    /// What acts for the chat the panel is on is seen there, and by its light: no other notice, no second pointer.
    static func beside(_ conversation: String?) -> Bool { chat != nil && conversation == chat }

    static func handle(id: JSON, _ a: Req) {
        func answer(_ result: JSON = ["ok": true]) { Writer.line(["id": id, "ok": true, "result": result]) }
        switch a.string("op") ?? "" {
        case "watch":
            chat = a.string("conversationId")
            panel = a.int("window").flatMap { id in CGWindowID(exactly: id).flatMap { id in a.point().map { (id, $0) } } }
            Overlay.panelShown(on: panel?.window)
            listen()
            answer()
        case "unwatch":
            clear()
            chat = nil
            Overlay.panelShown(on: nil)
            monitor.map(NSEvent.removeMonitor)
            monitor = nil
            answer()
        case "clear":
            clear()
            answer()
        case "pointer":
            answer(CGEvent(source: nil).map { ["x": .double($0.location.x), "y": .double($0.location.y)] } ?? .object([]))
        case "mark": mark(a, answer)
        default: Writer.line(["id": id, "ok": false, "error": "companion: unknown op", "code": .string(ErrorCode.usage)])
        }
    }

    // MARK: The light

    private static func clear() {
        number += 1
        run?.end()
        run = nil
        guard let stage else { return }
        stage.drawing.leave()
        // Nothing lies over her screen while there is nothing to show.
        let last = number
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) {
            MainActor.assumeIsolated {
                guard last == number, run == nil else { return }
                stage.panel.orderOut(nil)
                Overlay.lightShown(on: nil)
            }
        }
    }

    private static func mark(_ a: Req, _ answer: @escaping (JSON) -> Void) {
        let shows = a.string("why") == "show"
        number += 1
        let mine = number
        func none() {
            if mine == number { clear() }
            answer(.object([]))
        }
        guard chat != nil, !Guard.locked, !Session.personHasControl, Perm.accessibility, let pid = a.int("pid").map(pid_t.init),
              let target = LightTarget(pid: pid, window: a.int("windowId").flatMap(CGWindowID.init(exactly:)), through: panel?.window, writing: Act.textRoles,
                                       element: a.int("element").flatMap { Registry.of(pid).element($0) }, said: a.string("mark").flatMap(ControlMark.init),
                                       point: a.int("element") == nil ? a.point() : nil)
        else { return none() }
        LightTarget.queue.async {
            let found = target.find(scrolling: shows)
            DispatchQueue.main.async {
                MainActor.assumeIsolated {
                    guard let found, mine == number, chat != nil else { return none() }
                    run?.end()
                    guard let stage = stage(at: found.rect) else { return none() }
                    let lamp = panel.flatMap { panel in LightRun.place(panel.window)?.map { CGPoint(x: $0.minX + panel.lamp.x, y: $0.minY + panel.lamp.y) } }
                    stage.drawing.go(to: found.rect.offsetBy(dx: -stage.display.minX, dy: -stage.display.minY),
                                     from: lamp.map { CGPoint(x: $0.x - stage.display.minX, y: $0.y - stage.display.minY) },
                                     quick: !shows, still: NSWorkspace.shared.accessibilityDisplayShouldReduceMotion)
                    run = LightRun(target, found.look, drawing: stage.drawing, display: stage.display, lasting: shows ? nil : 0.9) { event in
                        DispatchQueue.main.async { MainActor.assumeIsolated { ended(mine, event, shows) } }
                    }
                    let r = found.rect
                    answer(["mark": .string("m\(mine)"), "at": ["x": .double(r.minX), "y": .double(r.minY), "w": .double(r.width), "h": .double(r.height)]])
                }
            }
        }
    }

    private static func ended(_ mine: Int, _ event: LightRun.End, _ shows: Bool) {
        guard mine == number else { return }
        // Its window went to another display: the light goes with it.
        if case .elsewhere(let rect) = event {
            guard let run, let stage = stage(at: rect) else { return }
            stage.drawing.go(to: rect.offsetBy(dx: -stage.display.minX, dy: -stage.display.minY), from: nil, quick: true, still: true)
            run.move(to: stage.drawing, display: stage.display)
            return
        }
        if event == .done { stage?.drawing.press() }
        clear()
        if shows { Writer.event("companion", [("mark", .string("m\(mine)")), ("pressed", .bool(event == .done))]) }
    }

    /// Faro has just pressed what the light is on.
    static func presses() { if run != nil { stage?.drawing.press() } }

    /// The sheet of glass over the display where `rect` is.
    private static func stage(at rect: CGRect) -> (panel: OverlayPanel, drawing: LightDrawing, display: CGRect)? {
        let middle = CGPoint(x: rect.midX, y: rect.midY)
        guard let screen = NSScreen.screens.first(where: { Overlay.cocoa($0.frame).contains(middle) }) else { return nil }
        let display = Overlay.cocoa(screen.frame)
        if stage?.display != display {
            stage?.panel.orderOut(nil)
            let panel = Overlay.panel(screen.frame, clickThrough: true)
            let drawing = LightDrawing(scale: screen.backingScaleFactor)
            let view = NSView(frame: NSRect(origin: .zero, size: screen.frame.size))
            view.layer = drawing.stage
            view.wantsLayer = true
            panel.contentView = view
            stage = (panel, drawing, display)
        }
        stage?.drawing.reset()
        stage?.panel.orderFrontRegardless()
        Overlay.lightShown(on: stage?.panel.windowNumber)
        return stage
    }

    // MARK: Her hands

    private static func listen() {
        guard monitor == nil else { return }
        monitor = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .leftMouseUp, .leftMouseDragged, .rightMouseDown, .otherMouseDown, .scrollWheel, .keyDown]) { event in
            MainActor.assumeIsolated { hers(event) }
        }
    }

    private static func hers(_ event: NSEvent) {
        guard event.cgEvent?.getIntegerValueField(.eventSourceUserData) != Input.marker else { return }
        let mouse = NSEvent.mouseLocation
        let at = CGPoint(x: mouse.x, y: (NSScreen.screens.first?.frame.height ?? 0) - mouse.y)
        switch event.type {
        case .leftMouseDown, .leftMouseUp: run?.button(down: event.type == .leftMouseDown, at: at)
        case .leftMouseDragged: run?.stir()
        case .scrollWheel: run?.stir(scroll: at)
        case .keyDown: run?.key(enter: event.keyCode == 36 || event.keyCode == 76, space: event.keyCode == 49)
        default: break
        }
        guard event.type != .leftMouseUp, event.type != .leftMouseDragged else { return }
        let now = ProcessInfo.processInfo.systemUptime
        // She can write or scroll for a while on one window: saying so a few times a second is enough.
        if let touched, now - touched.at < 0.25, event.type == .keyDown || event.type == .scrollWheel { return }
        // Through the panel, which is clear but for what it draws: a press on that holds Faro a moment for nothing.
        guard let window = event.type == .keyDown ? writing() : LightTarget.top(at: at, through: panel?.window), window.layer == 0 else { return }
        touched = (window.id, now)
        Writer.event("companion", [("touch", true), ("pid", .int(Int(window.pid))), ("windowId", .int(Int(window.id)))])
    }

    /// The window her keys go to. Those she types to the panel go to no window: it has the keyboard without being the app in front.
    private static func writing() -> CGWindowInfo? {
        guard let front = Apps.frontmost()?.processIdentifier else { return nil }
        if let holder = AXH.element(AXH.get(AXUIElementCreateSystemWide(), kAXFocusedApplicationAttribute)) {
            var pid: pid_t = 0
            guard AXUIElementGetPid(holder, &pid) == .success, pid == front else { return nil }
        }
        return Windows.frontWindow(pid: front)
    }
}

/// The control a light is on, as its app and the window server answer for it. Asked only from its own queue: an app
/// that does not answer holds nothing else.
class LightTarget: @unchecked Sendable {
    static let queue = DispatchQueue(label: "com.faro.light.app", qos: .userInitiated)

    private let pid: pid_t
    /// Faro's own panel, which does not hide what is behind it: it steps aside.
    private let through: CGWindowID?
    private let writing: Set<String>
    private var element: AXUIElement?
    /// What it said when it was read: a list draws others in its place.
    private let said: ControlMark?
    /// Where an app has no control to follow: that point of its window.
    private var spot: CGRect?
    /// What its content is seen through: the scroll views it is in, and its page.
    private var clips: [AXUIElement] = []
    /// The window, sheet or menu it is in.
    private var home: AXUIElement?
    private var known: [String?] = []
    private(set) var use = MarkFollow.Use.press
    private(set) var window: CGWindowID

    init?(pid: pid_t, window: CGWindowID?, through: CGWindowID?, writing: Set<String>, element: AXUIElement?, said: ControlMark?, point: CGPoint?) {
        guard element != nil || point != nil else { return nil }
        self.pid = pid
        self.window = window ?? 0
        self.through = through
        self.writing = writing
        self.element = element
        self.said = said
        spot = point.map { CGRect(x: $0.x - 14, y: $0.y - 14, width: 28, height: 28) }
    }

    /// Where it is now, if it can be seen. `scrolling`: one further down its page is brought into view first.
    func find(scrolling: Bool) -> (look: MarkFollow.Look, rect: CGRect)? {
        if let element {
            if let said, !said.holds(Engine.look(element)) { return nil }
            learn(element)
        }
        for turn in 0..<(scrolling ? 8 : 1) {
            if turn > 0 {
                if turn == 1, let element { guard AXUIElementPerformAction(element, "AXScrollToVisible" as CFString) == .success else { return nil } }
                usleep(60_000)
            }
            guard let box = element.map({ AXH.frame($0) }) ?? spot else { return nil }
            // A sheet or a menu is a window of its own over the one that was read.
            guard let owner = Self.top(at: CGPoint(x: box.midX, y: box.midY), through: through), owner.pid == pid,
                  owner.id == window || home.flatMap(AXH.frame).map({ VisibleWindow.sameFrame($0, owner.bounds) }) == true,
                  let look = look(in: owner.bounds) else { continue }
            window = owner.id
            var follow = MarkFollow(use: use, at: 0)
            follow.moved(owner.bounds, at: 0)
            _ = follow.saw(look, at: 0)
            if let rect = follow.rect { return (look, rect) }
        }
        return nil
    }

    private func learn(_ el: AXUIElement) {
        let (v, _) = AXH.multi(el, [kAXRoleAttribute, kAXSubroleAttribute, kAXTitleAttribute, kAXDescriptionAttribute])
        known = v.map(AXH.string)
        let role = known[0] ?? ""
        if SecretText.isSecureRole(role, subrole: known[1]) { use = .write(secret: true) }
        else if writing.contains(role) { use = .write(secret: false) }
        else if ["AXPopUpButton", "AXMenuButton", "AXMenuBarItem"].contains(role) { use = .open }
        clips = []
        home = nil
        var node = AXH.element(AXH.get(el, kAXParentAttribute))
        for _ in 0..<64 {
            guard let e = node, let role = AXH.string(AXH.get(e, kAXRoleAttribute)), role != "AXApplication" else { break }
            if ["AXScrollArea", "AXWebArea"].contains(role), clips.count < 4 { clips.append(e) }
            if ["AXWindow", "AXSheet", "AXPopover", "AXMenu", "AXDrawer"].contains(role) {
                home = e
                break
            }
            node = AXH.element(AXH.get(e, kAXParentAttribute))
        }
    }

    enum Answer { case here(MarkFollow.Look), gone, busy }

    /// `bounds`: its window, as the window server has it.
    func ask(in bounds: CGRect) -> Answer {
        guard let element else { return look(in: bounds).map(Answer.here) ?? .gone }
        if let look = look(in: bounds) { return .here(look) }
        var role: CFTypeRef?
        if AXUIElementCopyAttributeValue(element, kAXRoleAttribute as CFString, &role) == .cannotComplete { return .busy }
        // A page that draws its controls again puts another one, alike, in the same place.
        guard let last else { return .gone }
        var hit: AXUIElement?
        let at = CGPoint(x: bounds.minX + last.midX, y: bounds.minY + last.midY)
        guard AXUIElementCopyElementAtPosition(AXH.appElement(pid), Float(at.x), Float(at.y), &hit) == .success, let hit, same(hit) else { return .gone }
        self.element = hit
        learn(hit)
        return look(in: bounds).map(Answer.here) ?? .gone
    }

    /// Inside its window, the last time it was seen.
    private var last: CGRect?

    private func same(_ el: AXUIElement) -> Bool {
        AXH.multi(el, [kAXRoleAttribute, kAXSubroleAttribute, kAXTitleAttribute, kAXDescriptionAttribute]).0.map(AXH.string) == known
    }

    private func look(in bounds: CGRect) -> MarkFollow.Look? {
        guard let element else {
            guard let spot else { return nil }
            // It goes with its window: what it was put on is a place of that window, as it was first seen.
            if last == nil { last = spot.offsetBy(dx: -bounds.minX, dy: -bounds.minY) }
            return .init(window: bounds, frame: last!.offsetBy(dx: bounds.minX, dy: bounds.minY))
        }
        var wanted = [kAXPositionAttribute, kAXSizeAttribute, kAXFocusedAttribute, kAXRoleAttribute, kAXSubroleAttribute, kAXTitleAttribute, kAXDescriptionAttribute]
        if use == .write(secret: false) { wanted.append(kAXValueAttribute) }
        let (v, _) = AXH.multi(element, wanted)
        guard let p = AXH.point(v[0]), let s = AXH.size(v[1]) else { return nil }
        let frame = CGRect(origin: p, size: s), inside = frame.offsetBy(dx: -bounds.minX, dy: -bounds.minY)
        let names = v[3...6].map(AXH.string)
        if names != known {
            // Its text can change where it is («Descargar (3)»). A list reuses its rows for others as it scrolls.
            guard names[0...1] == known[0...1], let last, abs(last.minX - inside.minX) < 2, abs(last.minY - inside.minY) < 2 else { return nil }
            known = names
        }
        last = inside
        let clip = clips.compactMap(AXH.frame).reduce(nil as CGRect?) { $0?.intersection($1) ?? $1 }
        return .init(window: bounds, frame: frame, clip: clip, focused: AXH.bool(v[2]) == true, text: v.count > 7 ? AXH.string(v[7])?.hashValue : nil)
    }

    func covered(at p: CGPoint) -> Bool { Self.top(at: p, through: through)?.id != window }

    /// The window a click at `p` would go to. Faro's own light is not one, nor a veil another app lays over the whole
    /// display (the Dock has one, always).
    static func top(at p: CGPoint, through: CGWindowID? = nil) -> CGWindowInfo? {
        var display = CGMainDisplayID()
        var count: UInt32 = 0
        CGGetDisplaysWithPoint(p, 1, &display, &count)
        let whole = CGDisplayBounds(display)
        return Windows.onScreen().first { w in
            guard w.pid != getpid(), w.id != through, w.alpha > 0.01, w.bounds.contains(p) else { return false }
            return w.layer <= 0 || w.bounds.width * w.bounds.height < whole.width * whole.height * 0.9
        }
    }
}

/// A light that is on: goes with its control until it is done, or there is none. The window server is asked where the
/// window is at every frame while something moves; the app, as often as it answers.
final class LightRun: @unchecked Sendable {
    enum End: Equatable { case done, gone, faded, elsewhere(CGRect) }

    private static let queue = DispatchQueue(label: "com.faro.light", qos: .userInteractive)
    private static var now: Double { ProcessInfo.processInfo.systemUptime }

    private let target: LightTarget
    private var drawing: LightDrawing
    private var display: CGRect
    private let tell: (End) -> Void
    private var follow: MarkFollow
    private let timer = DispatchSource.makeTimerSource(flags: .strict, queue: queue)
    private var every = 0.0
    private var asked = 0.0
    private var asking = false
    private var looked = 0.0
    private var over = false
    private var leaving = false
    private var until: Double?

    init(_ target: LightTarget, _ look: MarkFollow.Look, drawing: LightDrawing, display: CGRect, lasting: Double?, tell: @escaping (End) -> Void) {
        self.target = target
        self.drawing = drawing
        self.display = display
        self.tell = tell
        follow = MarkFollow(use: target.use, at: Self.now)
        until = lasting.map { Self.now + $0 }
        follow.moved(look.window, at: Self.now)
        _ = follow.saw(look, at: Self.now)
        timer.setEventHandler { [weak self] in self?.tick() }
        pace(1 / 60)
        timer.resume()
    }

    deinit { timer.cancel() }

    func end() { Self.queue.sync { over = true; timer.cancel() } }

    func move(to drawing: LightDrawing, display: CGRect) {
        Self.queue.async {
            self.drawing = drawing
            self.display = display
            self.leaving = false
            self.draw()
        }
    }

    func stir(scroll: CGPoint? = nil) { Self.queue.async { self.follow.stir(at: Self.now, scroll: scroll); self.tick() } }
    func button(down: Bool, at p: CGPoint) { Self.queue.async { self.met(self.follow.button(down: down, at: p, now: Self.now)) } }
    func key(enter: Bool, space: Bool) { Self.queue.async { self.met(self.follow.key(enter: enter, space: space, now: Self.now)) } }

    private func met(_ event: MarkFollow.Event?) {
        // The light of a press of Faro's own waits for nothing of hers.
        guard let event, until == nil else { return }
        finish(event == .done ? .done : .gone)
    }

    private func finish(_ end: End) {
        guard !over else { return }
        over = true
        timer.cancel()
        tell(end)
    }

    private func pace(_ seconds: Double) {
        guard seconds != every else { return }
        every = seconds
        timer.schedule(deadline: .now() + seconds, repeating: seconds, leeway: .microseconds(500))
    }

    private func tick() {
        guard !over else { return }
        let now = Self.now
        if let until, now > until { return finish(.faded) }
        let place = Self.place(target.window)
        follow.moved(place ?? nil, at: now)
        // Closed, or its app has quit. One that is minimised or in another Space can come back.
        if place == nil { met(follow.saw(nil, at: now)) }
        let due = follow.pace(at: now)
        pace(due.window)
        if !asking, now - asked >= due.control { ask(at: now) }
        draw()
    }

    private func ask(at now: Double) {
        guard let window = follow.home else { return }
        asking = true
        asked = now
        // Whether another window is over it takes longer to know, and matters less.
        let spot = now - looked > 0.2 ? follow.spot : nil
        if spot != nil { looked = now }
        LightTarget.queue.async { [weak self, target] in
            let answer = target.ask(in: window)
            let covered = spot.map { target.covered(at: CGPoint(x: $0.midX, y: $0.midY)) }
            guard let self else { return }
            Self.queue.async {
                self.asking = false
                guard !self.over else { return }
                if let covered { self.follow.cover(covered) }
                switch answer {
                case .here(let look): self.met(self.follow.saw(look, at: Self.now))
                case .gone: self.met(self.follow.saw(nil, at: Self.now))
                case .busy: break
                }
                if !self.over { self.draw() }
            }
        }
    }

    private func draw() {
        guard let rect = follow.rect else { return drawing.show(.out) }
        let middle = CGPoint(x: rect.midX, y: rect.midY)
        if !display.contains(middle) {
            if !leaving { tell(.elsewhere(rect)) }
            leaving = true
            return
        }
        drawing.shape(rect.offsetBy(dx: -display.minX, dy: -display.minY))
        drawing.show(follow.unsure(at: Self.now) ? .dim : .lit)
    }

    /// One window as the window server has it, a tenth of a millisecond away: nil when there is no such window, and
    /// nowhere while it is off the screen.
    static func place(_ id: CGWindowID) -> CGRect?? {
        var pointer = UnsafeRawPointer(bitPattern: UInt(id))
        guard let ids = CFArrayCreate(kCFAllocatorDefault, &pointer, 1, nil),
              let window = (CGWindowListCreateDescriptionFromArray(ids) as? [NSDictionary])?.first else { return nil }
        guard (window[kCGWindowIsOnscreen as String] as? NSNumber)?.boolValue == true,
              let box = window[kCGWindowBounds as String] as? NSDictionary else { return .some(nil) }
        return .some(CGRect(dictionaryRepresentation: box as CFDictionary))
    }
}
