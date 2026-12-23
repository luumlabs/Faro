import Foundation

/// Match one focused accessibility window with one visible WindowServer surface, in screen points.
/// The frontmost surface comes first. Neither a background match nor a larger substitute is usable.
public enum VisibleWindow {
    /// WindowServer and Accessibility can round a fractional logical point differently.
    public static func sameFrame(_ a: CGRect, _ b: CGRect) -> Bool {
        abs(a.minX - b.minX) < 2 && abs(a.minY - b.minY) < 2 &&
            abs(a.width - b.width) < 2 && abs(a.height - b.height) < 2
    }

    /// Native actions are in global screen points, including negative coordinates on a
    /// second display. A drag cannot begin on one window and end in its neighbour.
    public static func accepts(points: [CGPoint], in bounds: CGRect, id: UInt32, pictured: Int?) -> Bool {
        guard id != 0, pictured == nil || Int(id) == pictured else { return false }
        return points.allSatisfy {
            $0.x.isFinite && $0.y.isFinite && $0.x >= bounds.minX && $0.y >= bounds.minY &&
                $0.x < bounds.maxX && $0.y < bounds.maxY
        }
    }

    /// A read may take several seconds. Reject a changed owner, window or geometry before
    /// using the pixels or handing them back with the earlier accessibility tree.
    public static func unchanged(pid: Int32, id: UInt32, frame: CGRect, owner: Int32?, window: UInt32?, bounds: CGRect?) -> Bool {
        pid > 1 && id != 0 && owner == pid && window == id && bounds == frame
    }

    /// AppKit can expose its traffic lights as a separate layer-zero surface with the
    /// default window title (redacted when screen recording is unavailable)
    /// immediately above their owner. Admit only the observed footprint, or a group whose
    /// controls can be tied to the focused AX window. Never skip an arbitrary small panel.
    public static func titleAccessory(_ box: CGRect, title: String?, owner: CGRect,
                                      buttons: [CGRect], requireButtons: Bool = false) -> Bool {
        let label = title?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
        guard ["", "window", "ventana"].contains(label), owner.contains(box),
              owner.width > box.width, owner.height > box.height else { return false }
        let dx = box.minX - owner.minX, dy = box.minY - owner.minY
        // Safari's unified toolbar insets the title controls farther than a standard title bar.
        // Away from the standard footprint the two-button AX proof below is mandatory.
        guard (3...18).contains(dx), (3...18).contains(dy),
              (48...90).contains(box.width), (15...28).contains(box.height) else { return false }
        let buttons = buttons.filter { !$0.isEmpty }
        guard buttons.allSatisfy({
            box.contains(CGPoint(x: $0.midX, y: $0.midY)) && abs($0.midY - box.midY) < 3
        }) else { return false }
        if buttons.count >= 2 {
            let centers = buttons.map(\.midX)
            guard let left = centers.min(), let right = centers.max() else { return false }
            return right - left >= 16
        }
        // Titled windows with only a close action can omit the other AX button attributes.
        return !requireButtons && abs(dx - 6) < 1 && abs(dy - 6) < 1 && abs(box.width - 66) < 1 && abs(box.height - 20) < 1
    }

    /// The surface of one accessibility window among all those of its app. Two can share a frame (documents one over
    /// the other, or in full screen on two Spaces): then the title tells them apart, whole or as what a browser adds
    /// its own name to for accessibility. Nil when nothing does.
    public static func own<T>(_ windows: [T], frame: CGRect, title: String?, bounds: (T) -> CGRect, name: (T) -> String?) -> T? {
        let alike = windows.filter { sameFrame(bounds($0), frame) }
        guard alike.count > 1 else { return alike.first }
        guard let title = TextUtil.nonEmpty(title) else { return nil }
        let named = alike.filter { name($0) == title }
        if !named.isEmpty { return named.count == 1 ? named[0] : nil }
        let begun = alike.filter { TextUtil.nonEmpty(name($0)).map(title.hasPrefix) == true }
        return begun.count == 1 ? begun[0] : nil
    }

    /// The windows that came up in an app between two looks at it: each one's number, and whether it is on screen. On
    /// another Space nothing of it is, and they are the ones it did not have.
    public static func opened(before: [UInt32: Bool], now: [UInt32: Bool]) -> Set<UInt32> {
        let here = now.values.contains(true)
        return Set(now.filter { here ? $0.value && before[$0.key] != true : before[$0.key] == nil }.keys)
    }

    public static func match<T>(_ windows: [T], frame: CGRect, bounds: (T) -> CGRect,
                                title: ((T) -> String?)? = nil, buttons: () -> [CGRect] = { [] }) -> T? {
        guard frame.width > 1, frame.height > 1, let front = windows.first else { return nil }
        func same(_ window: T) -> Bool {
            sameFrame(bounds(window), frame)
        }
        if same(front) { return windows.dropFirst().contains(where: same) ? nil : front }
        guard windows.count >= 2, same(windows[1]), let title,
              titleAccessory(bounds(front), title: title(front), owner: bounds(windows[1]), buttons: buttons()),
              !windows.dropFirst(2).contains(where: same) else { return nil }
        return windows[1]
    }
}
