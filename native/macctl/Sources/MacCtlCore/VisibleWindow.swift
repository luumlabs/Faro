import Foundation

/// Match one focused accessibility window with one visible WindowServer surface, in screen points.
/// The frontmost surface comes first. Neither a background match nor a larger substitute is usable.
public enum VisibleWindow {
    public static func match<T>(_ windows: [T], frame: CGRect, bounds: (T) -> CGRect) -> T? {
        guard frame.width > 1, frame.height > 1, let front = windows.first else { return nil }
        func same(_ window: T) -> Bool {
            let rect = bounds(window)
            return abs(rect.minX - frame.minX) < 2 && abs(rect.minY - frame.minY) < 2 &&
                abs(rect.width - frame.width) < 2 && abs(rect.height - frame.height) < 2
        }
        guard same(front), !windows.dropFirst().contains(where: same) else { return nil }
        return front
    }
}
