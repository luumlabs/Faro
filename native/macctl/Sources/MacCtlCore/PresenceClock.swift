import Foundation

/// How long she has been away from the Mac, without counting Faro's own keys. macOS's idle reading for the session
/// counts every event posted into it, so the keys Faro types with an app in front would read as her coming back.
/// Two sources tell hers apart: the Esc watcher's event tap, which sees each event and whether Faro marked it
/// (`saw`); and, when the newest event in the session is not Faro's last posted one, that event (`idle`).
/// Times are seconds on one monotonic clock.
public struct PresenceClock: Sendable {
    /// Faro's last event posted into her session (to the front app, not to one process).
    public private(set) var ours: Double?
    /// Her last input as last known.
    public private(set) var hers: Double?
    /// Her last input that leaves her where she is, and the last that can take her to another app.
    private var stayed: Double?
    private var acted: Double?
    /// An event this close after Faro's last one is taken for Faro's (the session stamps it a moment later).
    public static let slack = 0.25

    public init() {}

    public mutating func posted(at t: Double) { ours = max(ours ?? t, t) }

    /// An event of hers (not marked as Faro's) seen at `t`; `staying`: a key that writes or a scroll.
    public mutating func saw(hersAt t: Double, staying: Bool = false) {
        hers = max(hers ?? t, t)
        if staying { stayed = max(stayed ?? t, t) } else { acted = max(acted ?? t, t) }
    }

    /// Whether a key only writes. A shortcut, Return, Esc or a function key can take her to another app. No character:
    /// an accent waiting for its letter.
    public static func writes(_ character: UInt16?, shortcut: Bool) -> Bool {
        guard !shortcut else { return false }
        guard let c = character else { return true }
        let deletes: Set<UInt16> = [0x08, 0x7F]
        return deletes.contains(c) || c >= 0x20 && !(0xF700...0xF8FF).contains(c)
    }

    /// Seconds since her last input. `combined`: the session's seconds since its last event of any kind, read at `now`.
    public mutating func idle(combined: Double, now: Double) -> Double {
        let last = now - combined
        if let ours, last <= ours + Self.slack {
            // The newest event is Faro's own: hers is the last one known before it (unknown: the reading stands).
            guard let hers else { return combined }
            return max(0, now - hers)
        }
        saw(hersAt: last, staying: stayed.map { last <= $0 + Self.slack } ?? false)
        return max(0, now - (hers ?? last))
    }

    /// Seconds since her last input that could take her to another app: a click, a shortcut, a gesture.
    public mutating func hand(combined: Double, now: Double) -> Double {
        _ = idle(combined: combined, now: now)
        return acted.map { max(0, now - $0) } ?? .infinity
    }
}
