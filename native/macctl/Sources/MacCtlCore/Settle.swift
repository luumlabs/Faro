import Foundation

/// When an app has answered a step and is still, by what it says of itself through accessibility (macctl Pulse): the
/// next step goes then, or the window is read then, and not after a fixed while. An app may change something and say
/// nothing of it, so silence is waited for a little and never taken for «nothing happened».
public struct Settle: Sendable {
    public enum Sign: Sendable {
        /// Something opened, closed or was made: more of it usually follows.
        case built
        /// A value, a title, the focus, a selection: an answer, and also what a clock or a progress bar says for ever.
        case said
    }

    /// How long without a sign is still.
    static let quiet = 0.06
    private var answered: TimeInterval?
    private var built: TimeInterval?

    public init() {}

    public mutating func heard(_ sign: Sign, at now: TimeInterval) {
        if answered == nil { answered = now }
        if sign == .built { built = now }
    }

    /// How much longer to wait, at `now`, for a step that ended at `end` (0 or less: no more). `patience`: how long an
    /// app that says nothing is given; 0 for a step whose effect was seen, which only waits for what it opened.
    public func left(at now: TimeInterval, since end: TimeInterval, patience: TimeInterval, limit: TimeInterval) -> TimeInterval {
        var until = patience > 0 ? answered.map { $0 + Self.quiet } ?? end + patience : end
        if let built { until = max(until, built + Self.quiet) }
        return min(until, end + limit) - now
    }
}
