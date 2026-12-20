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
        let name = title ?? label ?? (n.role == "AXStaticText" ? value : nil)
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

/// Changes between two renderings of the same window, keyed by element id: what appeared, what went away and
/// what changed (its text: name, value, state). Order follows the new rendering.
public struct StateDiff: Equatable, Sendable {
    public var added: [StateLine]
    public var removed: [StateLine]
    public var changed: [StateLine]
    // A flat +/-/~ patch cannot describe a new sibling order, a moved
    // control or multiple occurrences of one ID. Send the current outline.
    private var needsOutline = false

    public init(added: [StateLine] = [], removed: [StateLine] = [], changed: [StateLine] = []) {
        self.added = added; self.removed = removed; self.changed = changed
    }

    public var isEmpty: Bool { !needsOutline && added.isEmpty && removed.isEmpty && changed.isEmpty }
    public var count: Int { added.count + removed.count + changed.count }

    public static func compute(old: [StateLine], new: [StateLine]) -> StateDiff {
        if old == new { return StateDiff() }
        var d = StateDiff()
        var oldById: [String: (index: Int, parent: String?)] = [:]
        var ancestors: [StateLine] = []
        func parent(of line: StateLine) -> String? {
            while let top = ancestors.last, top.depth >= line.depth { ancestors.removeLast() }
            let parent = ancestors.last?.id
            ancestors.append(line)
            return parent
        }
        for (i, line) in old.enumerated() {
            let parentID = parent(of: line)
            guard oldById[line.id] == nil else { d.needsOutline = true; continue }
            oldById[line.id] = (i, parentID)
        }
        ancestors.removeAll(keepingCapacity: true)
        var seen = Set<String>()
        var previous = -1
        for line in new {
            let parentID = parent(of: line)
            guard seen.insert(line.id).inserted else { d.needsOutline = true; continue }
            if let entry = oldById[line.id] {
                let source = old[entry.index]
                if entry.index < previous || entry.parent != parentID || source.depth != line.depth {
                    d.needsOutline = true
                }
                previous = entry.index
                if source.text != line.text { d.changed.append(line) }
            } else {
                d.added.append(line)
            }
        }
        for line in old where seen.insert(line.id).inserted {
            d.removed.append(line)
        }
        return d
    }

    /// A diff is worth sending instead of the full state when it is clearly smaller.
    public func worthIt(fullCount: Int) -> Bool {
        !needsOutline && fullCount > 0 && count * 2 < fullCount
    }

    /// `+ [41] Button "Enviar"` / `- [12] StaticText "Cargando…"` / `~ [7] TextField "Para" value="ana@…"`.
    public func render() -> String {
        var out: [String] = []
        for l in added { out.append("+ " + l.text) }
        for l in changed { out.append("~ " + l.text) }
        for l in removed { out.append("- " + l.text) }
        return out.joined(separator: "\n")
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
