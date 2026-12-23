import Foundation

/// What a step in the background brings to the front by itself (the app it pressed something in, the browser a link
/// opened) goes behind again: the app in front when the step began gets its place back, until a moment after the
/// step. Never one she went to herself, nor one that is only starting. Times are seconds on one monotonic clock.
public struct FrontLease: Sendable {
    /// How long after a step what it caused still arrives.
    public static let after = 1.0
    /// Her own input this recent (PresenceClock.hand) is what brought the app forward.
    public static let hand = 1.5

    private var held: (pid: Int32, until: Double)?

    public init() {}

    /// A step begins with this app in front. Right after another step the same one is kept: what that step brought
    /// forward may still be on its way back.
    public mutating func hold(_ front: Int32, at now: Double) {
        let kept = held.flatMap { now <= $0.until ? $0.pid : nil }
        held = (kept ?? front, .infinity)
    }

    public mutating func stepped(at now: Double) { held?.until = now + Self.after }
    public mutating func end() { held = nil }

    /// This app came to the front: the one to bring back, or nil when it stays there, and is then the one kept.
    /// `hand`: seconds since her last input that could have taken her there; `age`: since that app was launched.
    public mutating func came(_ pid: Int32, at now: Double, hand: Double, age: Double?) -> Int32? {
        guard let held, held.pid != pid, now <= held.until else { return nil }
        if hand > Self.hand, (age ?? .infinity) > Activations.grace { return held.pid }
        self.held?.pid = pid
        return nil
    }
}
