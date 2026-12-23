import CoreGraphics

/// The way of a drag, once pressed at its start. Stopped, it goes back over its steps to be let go where it began: let go
/// where it was, or where it was going, it would drop there what she stopped.
public enum DragPath {
    /// `stopped` is asked before each step and once more at the end. True: it got there.
    public static func follow(from a: CGPoint, to b: CGPoint, steps: Int = 12, stopped: () -> Bool, move: (CGPoint) -> Void) -> Bool {
        func point(_ i: Int) -> CGPoint {
            let t = CGFloat(i) / CGFloat(steps)
            return CGPoint(x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t)
        }
        for i in 0..<steps {
            if stopped() { return back(from: i) }
            move(point(i + 1))
        }
        return stopped() ? back(from: steps) : true

        func back(from i: Int) -> Bool {
            for i in stride(from: max(0, i - 1), through: 0, by: -1) { move(point(i)) }
            return false
        }
    }
}
