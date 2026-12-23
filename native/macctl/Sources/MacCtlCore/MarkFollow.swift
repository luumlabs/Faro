import CoreGraphics
import Foundation

/// The light that points at one control, told apart from the screen: where it is, when it waits out of sight, when what
/// it showed is gone and when she has done what it asked. What was seen comes in; macctl/Light.swift looks and draws.
public struct MarkFollow: Sendable {
    public enum Event: Equatable, Sendable {
        /// She pressed it, or has finished with the field.
        case done
        /// The control is not there any more.
        case gone
    }

    /// How she is done with it: letting go of the button over it, already when it goes down (what opens a menu), or
    /// writing (a field; `secret`, one whose text nobody reads).
    public enum Use: Equatable, Sendable { case press, open, write(secret: Bool) }

    /// One look at the control through its app, which can take a while to answer: `window` is where its window was
    /// then. `clip`: the part of it that shows the content the control is in.
    public struct Look: Sendable {
        public var window: CGRect
        public var frame: CGRect
        public var clip: CGRect?
        public var focused: Bool
        public var text: Int?
        public init(window: CGRect, frame: CGRect, clip: CGRect? = nil, focused: Bool = false, text: Int? = nil) {
            self.window = window
            self.frame = frame
            self.clip = clip
            self.focused = focused
            self.text = text
        }
    }

    /// Something moved this short a while ago: it is looked at as often as the screen is drawn.
    static let lively = 0.6
    /// A page can draw its controls again: the new one takes a moment to be there.
    static let missing = 0.45
    /// She has stopped writing.
    static let quiet = 2.5

    private let use: Use
    /// Its window as it was last said to be.
    public var home: CGRect? { window }
    private var window: CGRect?
    private var covered = false
    /// Inside its window, so that it goes with it at once when she drags it, without waiting for the app.
    private var place: CGRect?
    private var scroller: CGRect?
    private var stirred: Double
    private var scrolled = -Double.infinity
    private var answered = -Double.infinity
    private var lost: Double?
    private var held = false
    private var text: Int?
    private var wrote: Double?
    private var focused = false
    private var over = false

    public init(use: Use, at now: Double) {
        self.use = use
        stirred = now
    }

    /// Where the light is drawn, or nothing while the control is out of sight.
    public var rect: CGRect? { covered ? nil : spot }

    /// Where the control is, also behind another window.
    public var spot: CGRect? {
        guard let window, let place else { return nil }
        return place.offsetBy(dx: window.minX, dy: window.minY)
    }

    /// She scrolls and the app has not said yet where the control went: the light is not to be trusted meanwhile.
    public func unsure(at now: Double) -> Bool { now - scrolled < 0.15 && scrolled - answered > 0.05 }

    /// How often to look: at its window, and at the control itself.
    public func pace(at now: Double) -> (window: Double, control: Double) {
        now - stirred < Self.lively ? Self.close : Self.idle
    }
    private static let close: (window: Double, control: Double) = (1 / 120, 1 / 60)
    private static let idle: (window: Double, control: Double) = (1 / 20, 1 / 8)

    /// Its window as the window server has it now; nothing while it is minimised or in another Space.
    public mutating func moved(_ bounds: CGRect?, at now: Double) {
        if bounds != window { stirred = now }
        window = bounds
    }

    public mutating func cover(_ now: Bool) { covered = now }

    /// What the app answered: nil when it no longer has that control.
    public mutating func saw(_ look: Look?, at now: Double) -> Event? {
        guard !over else { return nil }
        guard let look else {
            guard let lost else {
                self.lost = now
                stirred = now
                return nil
            }
            guard now - lost > Self.missing else { return nil }
            over = true
            return .gone
        }
        lost = nil
        scroller = look.clip?.offsetBy(dx: -look.window.minX, dy: -look.window.minY)
        let seen = Self.visible(look)
        if seen != place {
            if place != nil {
                stirred = now
                answered = now
            }
            place = seen
        }
        let left = focused && !look.focused
        focused = look.focused
        guard case .write(let secret) = use else { return nil }
        if let old = text, let new = look.text, old != new { wrote = now }
        text = look.text ?? text
        if left, secret || wrote != nil { return finish() }
        if let wrote, now - wrote > Self.quiet { return finish() }
        return nil
    }

    /// The part of the control that can be seen, inside its window. A sliver of it is not worth a light.
    private static func visible(_ look: Look) -> CGRect? {
        let frame = look.frame
        guard frame.width >= 1, frame.height >= 1 else { return nil }
        let shown = frame.intersection(look.clip.map { $0.intersection(look.window) } ?? look.window)
        guard !shown.isNull, shown.width >= min(4, frame.width), shown.height >= min(4, frame.height),
              shown.width * shown.height >= frame.width * frame.height * 0.12 || shown.width * shown.height > 4000 else { return nil }
        return shown.offsetBy(dx: -look.window.minX, dy: -look.window.minY)
    }

    // MARK: Her hands

    /// Her keys or her fingers may be moving things. `scroll`: where she scrolls.
    public mutating func stir(at now: Double, scroll: CGPoint? = nil) {
        stirred = now
        guard let scroll, let window, scroller?.offsetBy(dx: window.minX, dy: window.minY).contains(scroll) == true else { return }
        // The first of a run: the app has a moment to say where things are going.
        if now - scrolled > 0.3 { answered = now }
        scrolled = now
    }

    public mutating func button(down: Bool, at point: CGPoint, now: Double) -> Event? {
        stirred = now
        guard !over, let rect else { held = false; return nil }
        let on = rect.insetBy(dx: -4, dy: -4).contains(point)
        if down {
            held = on
            return on && use == .open ? finish() : nil
        }
        defer { held = false }
        return held && on && use == .press ? finish() : nil
    }

    /// Return, or the space bar on what has the focus.
    public mutating func key(enter: Bool, space: Bool, now: Double) -> Event? {
        stirred = now
        guard !over, focused else { return nil }
        switch use {
        case .write(let secret): return enter && (secret || wrote != nil) ? finish() : nil
        case .press, .open: return enter || space ? finish() : nil
        }
    }

    private mutating func finish() -> Event {
        over = true
        return .done
    }
}
