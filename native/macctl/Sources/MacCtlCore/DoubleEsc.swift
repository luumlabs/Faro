/// Esc twice within a second: what stops Faro on the Mac, whichever app is in front. One Esc, or one held down, is hers
/// and reaches that app.
public struct DoubleEsc: Sendable {
    public static let key: Int64 = 53
    public static let within = 1.0
    private var first: Double?

    public init() {}

    /// A key of hers went down at `now` (seconds, monotonic): whether it is the second Esc. Anything typed between the
    /// two makes each of them the app's.
    public mutating func down(_ key: Int64 = DoubleEsc.key, repeated: Bool = false, at now: Double) -> Bool {
        if repeated { return false }
        let before = first
        first = nil
        guard key == Self.key else { return false }
        if let before, now - before <= Self.within { return true }
        first = now
        return false
    }
}
