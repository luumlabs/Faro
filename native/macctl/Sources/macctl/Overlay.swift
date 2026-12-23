import AppKit
import MacCtlCore

/*
 * What the person sees while the agent drives the Mac: a pill at the top of the screen ("Faro está usando tu Mac ·
 * Esc dos veces para parar", with a «Parar» button) and the agent's own cursor, which glides to each element it acts on
 * (the person's pointer never moves). Nothing here takes focus or activates an app: non-activating panels at the
 * assistive-technology level, click-through except the pill's button, and left out of screen captures.
 */

/// A panel that never becomes key or main, so clicking it does not activate the helper or steal focus.
final class OverlayPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

/// A button that reacts to the first click in a non-key panel.
final class PillButton: NSView {
    var title: String
    var action: () -> Void
    var prominent: Bool
    init(title: String, prominent: Bool = false, action: @escaping () -> Void) {
        self.title = title
        self.action = action
        self.prominent = prominent
        super.init(frame: .zero)
        wantsLayer = true
        layer?.cornerRadius = 11
        layer?.backgroundColor = (prominent ? NSColor.controlAccentColor : NSColor.white.withAlphaComponent(0.18)).cgColor
        setAccessibilityElement(true)
        setAccessibilityRole(.button)
        setAccessibilityLabel(title)
    }
    required init?(coder: NSCoder) { fatalError() }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseDown(with event: NSEvent) { action() }
    override func accessibilityPerformPress() -> Bool { action(); return true }
    override var intrinsicContentSize: NSSize {
        let w = (title as NSString).size(withAttributes: [.font: NSFont.systemFont(ofSize: 12, weight: .semibold)]).width
        return NSSize(width: ceil(w) + 22, height: 22)
    }
    override func draw(_ dirtyRect: NSRect) {
        let attrs: [NSAttributedString.Key: Any] = [.font: NSFont.systemFont(ofSize: 12, weight: .semibold), .foregroundColor: NSColor.white]
        let size = (title as NSString).size(withAttributes: attrs)
        (title as NSString).draw(at: NSPoint(x: (bounds.width - size.width) / 2, y: (bounds.height - size.height) / 2), withAttributes: attrs)
    }
}

/// What Faro's hand is drawn with, the same here and over the chat's live picture (`.live-hand` in ui/src/styles/live.css).
enum Ink {
    /// Its light: what marks an action of the agent.
    static let light = NSColor(srgbRed: 0xf0 / 255, green: 0xa6 / 255, blue: 0x3c / 255, alpha: 1)
    static let line = NSColor(srgbRed: 0x1d / 255, green: 0x1b / 255, blue: 0x19 / 255, alpha: 1)
    static let paper = NSColor(srgbRed: 0xff / 255, green: 0xfd / 255, blue: 0xf8 / 255, alpha: 1)
}

/// The agent's hand: an arrow drawn in ink and filled with Faro's light, with a little of that light round its tip,
/// which opens where it presses.
///
/// It is the arrow everyone reads as a pointer, and never the person's own, which is black on the same screen: the ink
/// is its outline, so it reads on a white page, and the light is what is seen of it on a dark one.
final class AgentCursorView: NSView {
    private let pool = CAGradientLayer()
    private let nib = CAShapeLayer()
    private let ring = CAShapeLayer()
    private let thread = CAShapeLayer()
    private var glide: CursorGlide?
    private var link: CADisplayLink?
    private var began: CFTimeInterval = 0
    private var stampOnArrival = false

    override init(frame: NSRect) {
        super.init(frame: frame)
        wantsLayer = true
        layer?.masksToBounds = false
        pool.type = .radial
        pool.colors = [0.58, 0.26, 0].map { (a: CGFloat) -> CGColor in Ink.light.withAlphaComponent(a).cgColor }
        pool.locations = [0, 0.52, 1]
        pool.startPoint = CGPoint(x: 0.5, y: 0.5)
        pool.endPoint = CGPoint(x: 1, y: 1)
        layer?.addSublayer(pool)
        // A thread of paper inside the ring: it reads on an amber page too.
        ring.strokeColor = Ink.light.cgColor
        ring.lineWidth = 2
        thread.strokeColor = Ink.paper.withAlphaComponent(0.7).cgColor
        thread.lineWidth = 1
        for part in [ring, thread] {
            part.fillColor = .clear
            part.opacity = 0
            layer?.addSublayer(part)
        }
        nib.fillColor = Ink.light.cgColor
        nib.strokeColor = Ink.line.cgColor
        nib.lineWidth = 1.7
        nib.lineJoin = .round
        nib.shadowColor = NSColor.black.cgColor
        nib.shadowOpacity = 0.3
        nib.shadowOffset = CGSize(width: 0, height: -1)
        nib.shadowRadius = 1.7
        layer?.addSublayer(nib)
    }

    required init?(coder: NSCoder) { fatalError() }

    override func viewDidChangeBackingProperties() {
        super.viewDidChangeBackingProperties()
        for part in [pool, nib, ring, thread] { part.contentsScale = window?.backingScaleFactor ?? 1 }
    }

    /// The side of the square panel the pointer lives in, and where its tip is inside it (from the top-left corner):
    /// room all around the tip for the ring to open without being cut by the panel's edge.
    static let box: CGFloat = 64
    static let tip: CGFloat = 24

    /// The arrow, as offsets from its tip with y growing down (the way it is drawn on paper). A layer's own space
    /// grows upward, so each point is turned over here: drawn as written, the pointer came out upside down, its tip
    /// two dozen points below the place it was acting on.
    private var nibPath: CGPath {
        let arrow: [(CGFloat, CGFloat)] = [(0, 0), (0, 19.5), (4.9, 15.2), (8.5, 23.1), (12.1, 21.5), (8.5, 13.7), (15, 13.7)]
        let p = CGMutablePath()
        for (i, (dx, dy)) in arrow.enumerated() {
            let point = CGPoint(x: Self.tip + dx, y: Self.box - Self.tip - dy)
            if i == 0 { p.move(to: point) } else { p.addLine(to: point) }
        }
        p.closeSubpath()
        return p
    }

    override func layout() {
        super.layout()
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        nib.frame = bounds
        nib.path = nibPath
        // Each round thing is its own small square centred on the tip: the ring grows from the point of the action.
        let round: [(CALayer, CGFloat)] = [(pool, 19.5), (ring, 17), (thread, 15.5)]
        for (part, radius) in round {
            part.frame = CGRect(x: Self.tip - radius, y: Self.box - Self.tip - radius, width: radius * 2, height: radius * 2)
            (part as? CAShapeLayer)?.path = CGPath(ellipseIn: part.bounds, transform: nil)
        }
        CATransaction.commit()
    }

    /// Run only during a move. Neither input dispatch nor the user's pointer waits for the visual.
    func move(to origin: CGPoint, pressed: Bool, animate: Bool) {
        guard let window else { return }
        let reduceMotion = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        // A control can be located first and then pressed before the first frame is drawn.
        if animate, !reduceMotion, glide?.destination == origin {
            stampOnArrival = stampOnArrival || pressed
            return
        }
        cancelMove()
        guard animate, let next = CursorGlide(from: window.frame.origin, to: origin, reduceMotion: reduceMotion) else {
            window.setFrameOrigin(origin)
            if pressed { stamp() }
            return
        }
        glide = next
        stampOnArrival = pressed
        began = CACurrentMediaTime()
        let clock = window.displayLink(target: self, selector: #selector(frameTick(_:)))
        link = clock
        clock.add(to: .main, forMode: .common)
    }

    @objc private func frameTick(_ clock: CADisplayLink) {
        guard clock === link else { return }
        guard let window, window.isVisible, let glide else { cancelMove(); return }
        let elapsed = clock.targetTimestamp - began
        window.setFrameOrigin(glide.position(after: elapsed))
        if elapsed >= glide.duration {
            let pressed = stampOnArrival
            cancelMove()
            if pressed { stamp() }
        }
    }

    func cancelMove() {
        link?.invalidate()
        link = nil
        glide = nil
        stampOnArrival = false
        for part in [ring, thread] { part.removeAllAnimations() }
    }

    /// The ring always opens at the final tip, never over another control on the way there.
    private func stamp() {
        let grow = CABasicAnimation(keyPath: "transform.scale")
        grow.fromValue = 0.3
        grow.toValue = 1.35
        let fade = CABasicAnimation(keyPath: "opacity")
        fade.fromValue = 0.95
        fade.toValue = 0
        let pulse = CAAnimationGroup()
        pulse.animations = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion ? [fade] : [grow, fade]
        pulse.duration = 0.42
        grow.duration = pulse.duration
        fade.duration = pulse.duration
        pulse.timingFunction = CAMediaTimingFunction(name: .easeOut)
        for part in [ring, thread] { part.add(pulse, forKey: "stamp") }
    }
}

@MainActor
enum Overlay {
    private static var actionPoint: (point: CGPoint, pid: pid_t, window: CGWindowID?, conversation: String?, at: Date, pressed: Bool, sequence: Int)?
    private static var actionSequence = 0

    /// The agent's pointer only, tied to the exact window. Never the owner's system pointer or desktop pixels.
    static func record(_ point: CGPoint?, pid: pid_t, window: CGWindowID?, conversation: String?) -> Int {
        actionSequence += 1
        actionPoint = point.map { ($0, pid, window, conversation, Date(), false, actionSequence) }
        // Beside her, the light is there already.
        pointAt(Light.beside(conversation) ? nil : point)
        return actionSequence
    }

    /// An asynchronous delivery may finish after another step took over. Never flash its target or
    /// re-resolve the window after a click removed the very control that was pressed.
    static func pressed(_ sequence: Int) {
        guard let target = actionPoint, target.sequence == sequence, Flags.shared.active,
              !Flags.shared.abortRequested, !Session.personHasControl, !Guard.locked else { return }
        actionSequence += 1
        actionPoint = (target.point, target.pid, target.window, target.conversation, Date(), true, actionSequence)
        if Light.beside(target.conversation) { return Light.presses() }
        pointAt(target.point, pressed: true)
    }

    static func liveCursor(pid: pid_t, window: CGWindowID, bounds: CGRect, conversation: String) -> JSON {
        guard !Session.personHasControl, let p = actionPoint, p.pid == pid, p.window == window,
              p.conversation == conversation, Date().timeIntervalSince(p.at) < 60, bounds.width > 0, bounds.height > 0, bounds.contains(p.point) else { return .null }
        return ["x": .double((p.point.x - bounds.minX) / bounds.width), "y": .double((p.point.y - bounds.minY) / bounds.height),
                "pressed": .bool(p.pressed && Date().timeIntervalSince(p.at) < 5), "sequence": .int(p.sequence)]
    }
    static func clearActivity() { actionPoint = nil }
    static var pill: OverlayPanel?
    static var pillText: NSTextField?
    static var pillDetail: NSTextField?
    static var cursor: OverlayPanel?
    /// Click-through cursor window id recorded thread-safely so occlusion checks never blame Faro's own pointer.
    private nonisolated static let cursorLock = NSLock()
    private nonisolated(unsafe) static var cursorWindowNumber: UInt32?
    private nonisolated(unsafe) static var lightWindowNumber: UInt32?
    private nonisolated(unsafe) static var panelWindowNumber: UInt32?
    static var handoffPanel: OverlayPanel?
    static var onHandback: (() -> Void)?
    /// Which fade of the pill is the current one (see PillFade).
    private static var fade = PillFade()

    static let level = NSWindow.Level(rawValue: Int(CGWindowLevelForKey(.assistiveTechHighWindow)))

    static func panel(_ rect: NSRect, clickThrough: Bool) -> OverlayPanel {
        let p = OverlayPanel(contentRect: rect, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        p.level = level
        p.isOpaque = false
        p.backgroundColor = .clear
        p.hasShadow = false
        p.ignoresMouseEvents = clickThrough
        p.hidesOnDeactivate = false
        p.isReleasedWhenClosed = false
        p.becomesKeyOnlyIfNeeded = true
        p.collectionBehavior = [.canJoinAllSpaces, .stationary, .ignoresCycle, .fullScreenAuxiliary]
        // Never in a screenshot the agent takes (it would see its own overlay).
        p.sharingType = .none
        return p
    }

    /// Global (top-left origin) rect → Cocoa screen rect.
    static func cocoa(_ r: CGRect) -> NSRect {
        let h = NSScreen.screens.first?.frame.height ?? 0
        return NSRect(x: r.origin.x, y: h - r.origin.y - r.height, width: r.width, height: r.height)
    }

    static func screen(near r: CGRect?) -> NSScreen? {
        guard let r else { return NSScreen.main ?? NSScreen.screens.first }
        let c = cocoa(r)
        let mid = NSPoint(x: c.midX, y: c.midY)
        return NSScreen.screens.first(where: { $0.frame.contains(mid) }) ?? NSScreen.main ?? NSScreen.screens.first
    }

    static func show(agent: String?, app: String?, near: CGRect?) {
        // The panel she has open says it, and stops it.
        if Light.beside(Act.conversation) { return }
        if pill == nil { buildPill() }
        guard let pill, let scr = screen(near: near) else { return }
        let who = agent.map { "\($0) · " } ?? ""
        pillDetail?.stringValue = app.map { "\(who)\($0)" } ?? (agent ?? "")
        pill.contentView?.layoutSubtreeIfNeeded()
        let size = pill.contentView?.fittingSize ?? NSSize(width: 360, height: 40)
        let vf = scr.visibleFrame
        pill.setFrame(NSRect(x: vf.midX - size.width / 2, y: vf.maxY - size.height - 10, width: size.width, height: size.height), display: true)
        // Hidden, or on its way out (a fade-out that has not ended is not «shown»): brought back to full view.
        if fade.show(visible: pill.isVisible) {
            if !pill.isVisible {
                pill.alphaValue = 0
                pill.orderFrontRegardless()
            }
            NSAnimationContext.runAnimationGroup { $0.duration = 0.18; pill.animator().alphaValue = 1 }
        }
    }

    static func buildPill() {
        let p = panel(NSRect(x: 0, y: 0, width: 380, height: 40), clickThrough: false)
        let fx = NSVisualEffectView()
        fx.material = .hudWindow
        fx.blendingMode = .behindWindow
        fx.state = .active
        fx.wantsLayer = true
        fx.layer?.cornerRadius = 20
        fx.layer?.masksToBounds = true
        let dot = NSView()
        dot.wantsLayer = true
        dot.layer?.backgroundColor = NSColor.controlAccentColor.cgColor
        dot.layer?.cornerRadius = 4
        let title = NSTextField(labelWithString: OverlayText.pillTitle.text)
        title.font = .systemFont(ofSize: 13, weight: .semibold)
        title.textColor = .white
        let detail = NSTextField(labelWithString: "")
        detail.font = .systemFont(ofSize: 11)
        detail.textColor = NSColor.white.withAlphaComponent(0.7)
        detail.lineBreakMode = .byTruncatingTail
        let texts = NSStackView(views: [title, detail])
        texts.orientation = .vertical
        texts.alignment = .leading
        texts.spacing = 0
        let stop = PillButton(title: OverlayText.pillStop.text) { EscWatch.stop(reason: "button") }
        let row = NSStackView(views: [dot, texts, stop])
        row.orientation = .horizontal
        row.alignment = .centerY
        row.spacing = 10
        row.edgeInsets = NSEdgeInsets(top: 7, left: 14, bottom: 7, right: 9)
        row.translatesAutoresizingMaskIntoConstraints = false
        fx.addSubview(row)
        NSLayoutConstraint.activate([
            dot.widthAnchor.constraint(equalToConstant: 8), dot.heightAnchor.constraint(equalToConstant: 8),
            row.leadingAnchor.constraint(equalTo: fx.leadingAnchor), row.trailingAnchor.constraint(equalTo: fx.trailingAnchor),
            row.topAnchor.constraint(equalTo: fx.topAnchor), row.bottomAnchor.constraint(equalTo: fx.bottomAnchor),
            detail.widthAnchor.constraint(lessThanOrEqualToConstant: 320),
        ])
        p.contentView = fx
        p.setAccessibilityLabel(OverlayText.pillLabel.text)
        pill = p
        pillText = title
        pillDetail = detail
    }

    /// The agent's cursor glides to `point` (global coordinates), where it is about to act.
    private static func pointAt(_ point: CGPoint?, pressed: Bool = false) {
        guard let point, Flags.shared.active, !Guard.locked,
              let display = NSScreen.screens.first(where: { cocoa($0.frame).contains(point) }) else {
            hideCursor()
            return
        }
        if cursor == nil {
            let side = AgentCursorView.box
            let c = panel(NSRect(x: 0, y: 0, width: side, height: side), clickThrough: true)
            c.contentView = AgentCursorView(frame: NSRect(x: 0, y: 0, width: side, height: side))
            cursor = c
        }
        guard let cursor, let view = cursor.contentView as? AgentCursorView else { return }
        if cursor.windowNumber > 0 {
            cursorLock.lock()
            cursorWindowNumber = UInt32(cursor.windowNumber)
            cursorLock.unlock()
        }
        let origin = cocoa(CGRect(x: point.x - AgentCursorView.tip, y: point.y - AgentCursorView.tip, width: AgentCursorView.box, height: AgentCursorView.box)).origin
        // Don't cross a gap between monitors or animate along an unrelated display.
        view.move(to: origin, pressed: pressed, animate: cursor.isVisible && cursor.screen == display)
        if !cursor.isVisible { cursor.orderFrontRegardless() }
    }

    static func hide() {
        if let pill, pill.isVisible {
            let token = fade.hide()
            NSAnimationContext.runAnimationGroup({ $0.duration = 0.15; pill.animator().alphaValue = 0 }, completionHandler: {
                MainActor.assumeIsolated {
                    switch fade.ended(token, acting: Flags.shared.active) {
                    case .remove: pill.orderOut(nil)
                    case .restore: pill.alphaValue = 1
                    case .superseded: break
                    }
                }
            })
        }
        hideCursor()
    }

    private static func hideCursor() {
        (cursor?.contentView as? AgentCursorView)?.cancelMove()
        cursor?.orderOut(nil)
        cursorLock.lock()
        cursorWindowNumber = nil
        cursorLock.unlock()
    }

    /// The panel of the light (Light.swift), which nothing can be clicked through to either.
    nonisolated static func lightShown(on window: Int?) {
        cursorLock.lock()
        lightWindowNumber = window.flatMap { $0 > 0 ? UInt32($0) : nil }
        cursorLock.unlock()
    }

    /// The panel she has Faro in, while it is open: it lets a click through where it draws nothing, and steps aside where it does.
    nonisolated static func panelShown(on window: CGWindowID?) {
        cursorLock.lock()
        panelWindowNumber = window
        cursorLock.unlock()
    }

    nonisolated static func ownWindowIds() -> Set<UInt32> {
        cursorLock.lock()
        defer { cursorLock.unlock() }
        return Set([cursorWindowNumber, lightWindowNumber, panelWindowNumber].compactMap { $0 })
    }

    // MARK: «Tomar el control»

    static func showHandoff(reason: String, onBack: @escaping () -> Void) {
        hideHandoff()
        onHandback = onBack
        let p = panel(NSRect(x: 0, y: 0, width: 440, height: 64), clickThrough: false)
        let fx = NSVisualEffectView()
        fx.material = .hudWindow
        fx.state = .active
        fx.wantsLayer = true
        fx.layer?.cornerRadius = 16
        fx.layer?.masksToBounds = true
        let title = NSTextField(labelWithString: OverlayText.handoffTitle.text)
        title.font = .systemFont(ofSize: 13, weight: .semibold)
        title.textColor = .white
        let body = NSTextField(wrappingLabelWithString: reason.isEmpty ? OverlayText.handoffBody.text : reason)
        body.font = .systemFont(ofSize: 12)
        body.textColor = NSColor.white.withAlphaComponent(0.8)
        body.maximumNumberOfLines = 3
        let texts = NSStackView(views: [title, body])
        texts.orientation = .vertical
        texts.alignment = .leading
        texts.spacing = 2
        let back = PillButton(title: OverlayText.handoffBack.text, prominent: true) {
            let cb = Overlay.onHandback
            Overlay.hideHandoff()
            cb?()
        }
        let row = NSStackView(views: [texts, back])
        row.orientation = .horizontal
        row.alignment = .centerY
        row.spacing = 12
        row.edgeInsets = NSEdgeInsets(top: 10, left: 16, bottom: 10, right: 12)
        row.translatesAutoresizingMaskIntoConstraints = false
        fx.addSubview(row)
        NSLayoutConstraint.activate([
            row.leadingAnchor.constraint(equalTo: fx.leadingAnchor), row.trailingAnchor.constraint(equalTo: fx.trailingAnchor),
            row.topAnchor.constraint(equalTo: fx.topAnchor), row.bottomAnchor.constraint(equalTo: fx.bottomAnchor),
            body.widthAnchor.constraint(lessThanOrEqualToConstant: 300),
        ])
        p.contentView = fx
        fx.layoutSubtreeIfNeeded()
        let size = fx.fittingSize
        if let scr = NSScreen.main ?? NSScreen.screens.first {
            let vf = scr.visibleFrame
            p.setFrame(NSRect(x: vf.midX - size.width / 2, y: vf.maxY - size.height - 10, width: size.width, height: size.height), display: true)
        }
        p.orderFrontRegardless()
        handoffPanel = p
    }

    static func hideHandoff() {
        handoffPanel?.orderOut(nil)
        handoffPanel = nil
        onHandback = nil
    }
}
