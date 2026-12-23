import Foundation

/// The windows of an app as accessibility and the window server each have them, in screen points.
public enum VisibleWindow {
    /// WindowServer and Accessibility can round a fractional logical point differently.
    public static func sameFrame(_ a: CGRect, _ b: CGRect) -> Bool {
        abs(a.minX - b.minX) < 2 && abs(a.minY - b.minY) < 2 &&
            abs(a.width - b.width) < 2 && abs(a.height - b.height) < 2
    }

    /// AppKit can expose its traffic lights as a separate layer-zero surface with the
    /// default window title (redacted when screen recording is unavailable)
    /// immediately above their owner. Admit only a group whose controls can be tied to
    /// that accessibility window. Never skip an arbitrary small panel.
    public static func titleAccessory(_ box: CGRect, title: String?, owner: CGRect, buttons: [CGRect]) -> Bool {
        let label = title?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
        guard ["", "window", "ventana"].contains(label), owner.contains(box),
              owner.width > box.width, owner.height > box.height else { return false }
        let dx = box.minX - owner.minX, dy = box.minY - owner.minY
        // Safari's unified toolbar insets the title controls farther than a standard title bar.
        guard (3...18).contains(dx), (3...18).contains(dy),
              (48...90).contains(box.width), (15...28).contains(box.height) else { return false }
        let buttons = buttons.filter { !$0.isEmpty }
        guard buttons.allSatisfy({
            box.contains(CGPoint(x: $0.midX, y: $0.midY)) && abs($0.midY - box.midY) < 3
        }) else { return false }
        let centers = buttons.map(\.midX)
        guard buttons.count >= 2, let left = centers.min(), let right = centers.max() else { return false }
        return right - left >= 16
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
}
