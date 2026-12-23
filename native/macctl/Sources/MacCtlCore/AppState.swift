import Foundation

/// One rendered element of an app's state: its stable id (the number the agent acts on), depth and text.
public struct StateLine: Equatable, Sendable {
    public var id: String
    public var depth: Int
    public var text: String
    public init(id: String, depth: Int, text: String) {
        self.id = id; self.depth = depth; self.text = text
    }
    public var rendered: String { String(repeating: "  ", count: depth) + text }
}

/// The app-state text the agent reads (`get_app_state`-like): an indented accessibility outline where every
/// element carries a stable numeric id, e.g. `[12] Button "Guardar" (Press)`.
public enum StateText {
    /// Flattens a pruned tree whose refs are element ids into lines.
    public static func lines(_ root: TreeNode, depth: Int = 0) -> [StateLine] {
        var out: [StateLine] = []
        func walk(_ n: TreeNode, _ d: Int) {
            out.append(StateLine(id: n.ref, depth: d, text: line(n)))
            for c in n.children { walk(c, d + 1) }
        }
        walk(root, depth)
        return out
    }

    /// `AXButton` → `Button`: the agent reads fewer tokens; action names are mapped back when performing.
    public static func compactRole(_ r: String?) -> String {
        guard let r, !r.isEmpty else { return "Unknown" }
        return r.hasPrefix("AX") ? String(r.dropFirst(2)) : r
    }

    public static func line(_ n: TreeNode) -> String {
        var s = "[\(n.ref)] \(compactRole(n.role))"
        if let sr = TextUtil.nonEmpty(n.subrole), sr != "AXUnknown", sr != n.role { s += ":" + compactRole(sr) }
        let title = TextUtil.nonEmpty(n.title)
        let label = TextUtil.nonEmpty(n.label)
        let value = TextUtil.nonEmpty(n.value)
        let name = title ?? label ?? (n.role == "AXStaticText" ? value : n.said.isEmpty ? nil : TextUtil.truncate(n.said.joined(separator: " · "), 400))
        if let name { s += " " + TreeText.quote(name) }
        if let title, let label, title != label { s += " desc=" + TreeText.quote(label) }
        if let value, value != name { s += " value=" + TreeText.quote(value) }
        if let p = TextUtil.nonEmpty(n.placeholder) { s += " placeholder=" + TreeText.quote(p) }
        if n.role == "AXSecureTextField" || n.subrole == "AXSecureTextField" { s += " (contraseña: solo la persona)" }
        let isMenu = n.role == "AXMenuItem" || n.role == "AXMenuBarItem" || n.role == "AXMenu"
        let acts = n.actions.filter {
            !TreePruner.hiddenTextActions.contains($0) && !(isMenu && TreePruner.menuNoiseActions.contains($0))
        }.map(compactRole)
        if !acts.isEmpty { s += " (" + acts.joined(separator: ", ") + ")" }
        if n.enabled == false { s += " disabled" }
        if n.focused == true { s += " focused" }
        if n.more > 0 { s += " (+\(n.more) more)" }
        return s
    }
}

/// Finding text inside an element's value, in the UTF-16 units accessibility ranges use.
public enum TextFind {
    /// The occurrence of `needle` (with `prefix` right before it and `suffix` right after, when given).
    public static func range(of needle: String, in text: String, prefix: String? = nil, suffix: String? = nil) -> (location: Int, length: Int)? {
        guard !needle.isEmpty else { return nil }
        let ns = text as NSString
        let prefixCount = prefix?.count ?? 0, suffixCount = suffix?.count ?? 0
        func before(_ end: Int, count: Int) -> String {
            var start = end
            for _ in 0..<count {
                guard start > 0 else { break }
                start = ns.rangeOfComposedCharacterSequence(at: start - 1).location
            }
            return ns.substring(with: NSRange(location: start, length: end - start))
        }
        func after(_ start: Int, count: Int) -> String {
            var end = start
            for _ in 0..<count {
                guard end < ns.length else { break }
                end = NSMaxRange(ns.rangeOfComposedCharacterSequence(at: end))
            }
            return ns.substring(with: NSRange(location: start, length: end - start))
        }
        var search = NSRange(location: 0, length: ns.length)
        while search.length > 0 {
            let r = ns.range(of: needle, options: [], range: search)
            if r.location == NSNotFound { return nil }
            let end = r.location + r.length
            // Compare only the adjoining graphemes, retaining Swift's canonical Unicode equivalence.
            let okPrefix = prefix.map { $0.isEmpty || before(r.location, count: prefixCount) == $0 } ?? true
            let okSuffix = suffix.map { $0.isEmpty || after(end, count: suffixCount) == $0 } ?? true
            if okPrefix && okSuffix { return (r.location, r.length) }
            let next = r.location + 1
            search = NSRange(location: next, length: max(0, ns.length - next))
        }
        return nil
    }
}
