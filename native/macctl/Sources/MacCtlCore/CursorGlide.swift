import Foundation

/// Visual movement only. Targets are global window origins in points. Starting a new glide from
/// the current on-screen origin lets a second action take over without jumping to the old destination.
public struct CursorGlide: Sendable {
    private let start: CGPoint
    public let destination: CGPoint
    public let duration: TimeInterval

    public init?(from start: CGPoint, to destination: CGPoint, reduceMotion: Bool) {
        let distance = hypot(destination.x - start.x, destination.y - start.y)
        guard !reduceMotion, distance.isFinite, distance > 1 else { return nil }
        self.start = start
        self.destination = destination
        duration = min(0.22, 0.07 + sqrt(distance) * 0.004)
    }

    /// Zero velocity at either end. Always land exactly, including if a busy main thread skipped a frame.
    public func position(after elapsed: TimeInterval) -> CGPoint {
        guard elapsed > 0 else { return start }
        guard elapsed < duration else { return destination }
        let t = elapsed / duration
        let progress = t * t * (3 - 2 * t)
        return CGPoint(x: start.x + (destination.x - start.x) * progress,
                       y: start.y + (destination.y - start.y) * progress)
    }
}
