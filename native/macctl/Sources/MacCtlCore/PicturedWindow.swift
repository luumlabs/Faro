import CoreGraphics
import Foundation

/// A step's x/y are pixels of a capture of one window, turned into screen points from where that window was then
/// (the server's toScreen). Once it moved, changed size or closed, what was at that point is somewhere else: nothing
/// is pressed there.
public enum PicturedWindow {
    /// Why the step's point no longer falls where the model saw it, or nil. `then`: the window's frame in the capture;
    /// `now`: its frame now (nil: gone).
    public static func stale(then: CGRect, now: CGRect?) -> String? {
        guard let now else { return "the window these pixels were captured from is no longer there" }
        // The capture rounds its frame to one decimal.
        if abs(now.minX - then.minX) > 1 || abs(now.minY - then.minY) > 1 { return "the window moved since the capture these pixels come from" }
        if abs(now.width - then.width) > 1 || abs(now.height - then.height) > 1 { return "the window changed size since the capture these pixels come from" }
        return nil
    }

    /// The innermost element at a point of a window, by the frames of what is in it: the app itself only says what is
    /// at a point of the window it has in front there. Of two that hold the point, the smaller.
    public static func innermost<E>(of window: E, at p: CGPoint, children: (E) -> [(element: E, frame: CGRect?)]) -> E {
        var found = window
        for _ in 0..<64 {
            let holding = children(found).compactMap { child in child.frame.map { (child.element, $0) } }.filter { $0.1.contains(p) }
            guard let next = holding.min(by: { $0.1.width * $0.1.height < $1.1.width * $1.1.height }) else { return found }
            found = next.0
        }
        return found
    }
}
