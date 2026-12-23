import Foundation

public struct Frame: Equatable, Sendable {
    public var x: Double, y: Double, w: Double, h: Double
    public init(x: Double, y: Double, w: Double, h: Double) {
        self.x = x; self.y = y; self.w = w; self.h = h
    }
    public var json: JSON {
        ["x": .double(round1(x)), "y": .double(round1(y)), "w": .double(round1(w)), "h": .double(round1(h))]
    }
    public var rect: CGRect { CGRect(x: x, y: y, width: w, height: h) }
}

/// One accessibility element of a reading; `ref` is the number it is given (Registry).
public struct TreeNode: Equatable, Sendable {
    public var ref: String
    public var role: String?
    public var subrole: String?
    public var title: String?
    public var label: String?
    public var value: String?
    public var placeholder: String?
    public var identifier: String?
    public var enabled: Bool?
    public var focused: Bool?
    public var frame: Frame?
    public var actions: [String]
    public var children: [TreeNode]
    /// Children that exist but are not included (depth/size limits, rows of a long list out of view).
    public var more: Int
    /// Scrolled out of view, as far as its frame says.
    public var away = false
    /// The texts in it, of a row that is told in one line.
    public var said: [String] = []

    public init(
        ref: String, role: String? = nil, subrole: String? = nil, title: String? = nil,
        label: String? = nil, value: String? = nil, placeholder: String? = nil,
        identifier: String? = nil, enabled: Bool? = nil, focused: Bool? = nil, frame: Frame? = nil,
        actions: [String] = [], children: [TreeNode] = [], more: Int = 0
    ) {
        self.ref = ref; self.role = role; self.subrole = subrole; self.title = title
        self.label = label; self.value = value; self.placeholder = placeholder
        self.identifier = identifier; self.enabled = enabled; self.focused = focused
        self.frame = frame; self.actions = actions; self.children = children; self.more = more
    }

    /// Total number of nodes in this subtree (including self).
    public var count: Int { 1 + children.reduce(0) { $0 + $1.count } }
}

/// The order a window is read in, and kept in when it does not all fit: what is in view before what is scrolled away,
/// and the overview before the detail.
public struct ReadingOrder<Item> {
    private var inView: [Item] = [], away: [Item] = []
    private var next = (inView: 0, away: 0)
    public init() {}

    public var isEmpty: Bool { next.inView == inView.count && next.away == away.count }

    public mutating func add(_ item: Item, away isAway: Bool) {
        if isAway { away.append(item) } else { inView.append(item) }
    }

    public mutating func take() -> Item? {
        if next.inView < inView.count { defer { next.inView += 1 }; return inView[next.inView] }
        if next.away < away.count { defer { next.away += 1 }; return away[next.away] }
        return nil
    }
}

/// The places of a list outside `inView`, from the nearest to the farthest.
public func outward(from inView: ClosedRange<Int>, of count: Int) -> [Int] {
    var places: [Int] = []
    var (above, below) = (inView.lowerBound - 1, inView.upperBound + 1)
    while above >= 0 || below < count {
        if below < count { places.append(below); below += 1 }
        if above >= 0 { places.append(above); above -= 1 }
    }
    return places
}

public enum TreePruner {
    /// Purely structural containers that may be collapsed when they carry no text/action.
    public static let structuralRoles: Set<String> = [
        "AXGroup", "AXScrollArea", "AXSplitGroup", "AXLayoutArea", "AXLayoutItem", "AXUnknown",
        "AXGenericElement",
    ]
    /// Leaf roles dropped entirely when they carry no text/action.
    public static let droppableLeafRoles: Set<String> = structuralRoles.union(["AXStaticText", "AXImage"])
    /// Actions nearly every element exposes; they do not make a node "interactive".
    public static let passiveActions: Set<String> = [
        "AXScrollToVisible", "AXShowDefaultUI", "AXShowAlternateUI", "AXShowMenu",
    ]
    /// Actions hidden from the text rendering (noise for an LLM).
    public static let hiddenTextActions: Set<String> = ["AXScrollToVisible", "AXShowDefaultUI", "AXShowAlternateUI"]
    /// Actions every menu element exposes; hidden from text for menu roles.
    public static let menuNoiseActions: Set<String> = ["AXCancel", "AXPick"]

    public static func hasText(_ n: TreeNode) -> Bool {
        TextUtil.nonEmpty(n.title) != nil || TextUtil.nonEmpty(n.label) != nil
            || TextUtil.nonEmpty(n.value) != nil || TextUtil.nonEmpty(n.placeholder) != nil || !n.said.isEmpty
    }

    public static func hasMeaningfulAction(_ n: TreeNode) -> Bool {
        n.actions.contains { !passiveActions.contains($0) }
    }

    /// True when the node is a structural container with nothing for the agent to read or do.
    public static func isBare(_ n: TreeNode) -> Bool {
        !hasText(n) && !hasMeaningfulAction(n) && n.focused != true
    }

    /// Heuristic used while crawling: a bare structural node with exactly one child will
    /// probably be collapsed, so it should not consume depth budget.
    public static func isCollapsibleCandidate(role: String?, hasText: Bool, childCount: Int) -> Bool {
        childCount == 1 && !hasText && structuralRoles.contains(role ?? "AXUnknown")
    }

    /// Prunes below `root` (the root itself is always kept):
    ///  - bare structural nodes with a single child are replaced by that child
    ///  - bare structural/static-text/image leaves are dropped
    public static func prune(_ root: TreeNode) -> TreeNode {
        var r = root
        r.children = root.children.compactMap(pruneSubtree)
        return r
    }

    static func pruneSubtree(_ node: TreeNode) -> TreeNode? {
        var n = node
        n.children = node.children.compactMap(pruneSubtree)
        // Menu separators: untitled, disabled, childless menu items.
        if n.role == "AXMenuItem", n.enabled == false, n.children.isEmpty, n.more == 0, !hasText(n) { return nil }
        guard isBare(n), n.more == 0 else { return n }
        let role = n.role ?? "AXUnknown"
        if n.children.isEmpty, droppableLeafRoles.contains(role) { return nil }
        if n.children.count == 1, structuralRoles.contains(role) { return n.children.first }
        return n
    }

    /// Keeps at most `max` nodes, and those whose lines fit in `room` characters, in ReadingOrder. Parents of removed
    /// nodes get their `more` count increased.
    public static func limit(_ roots: [TreeNode], max: Int, room: Int = .max) -> (roots: [TreeNode], dropped: Int) {
        var all: [(node: TreeNode, depth: Int, children: [Int])] = []
        func lay(_ node: TreeNode, _ depth: Int) -> Int {
            let i = all.count
            all.append((node, depth, []))
            all[i].children = node.children.map { lay($0, depth + 1) }
            return i
        }
        let tops = roots.map { lay($0, 0) }
        var order = ReadingOrder<Int>()
        for i in tops { order.add(i, away: false) }
        var kept = [Bool](repeating: false, count: all.count), count = 0, room = room
        while count < max, let i = order.take() {
            if room < .max {
                room -= StateLine(id: "", depth: all[i].depth, text: StateText.line(all[i].node)).rendered.utf16.count + 1
                if room < 0 { break }
            }
            kept[i] = true
            count += 1
            for child in all[i].children { order.add(child, away: all[child].node.away) }
        }
        guard count < all.count else { return (roots, 0) }
        func rest(_ indexes: [Int]) -> [TreeNode] {
            indexes.filter { kept[$0] }.map { i in
                var node = all[i].node
                node.children = rest(all[i].children)
                node.more += all[i].children.count - node.children.count
                return node
            }
        }
        return (rest(tops), all.count - count)
    }
}

/// How a name or a value is written in the outline.
public enum TreeText {
    public static func quote(_ s: String) -> String {
        var out = "\""
        for ch in s {
            switch ch {
            case "\\": out += "\\\\"
            case "\"": out += "\\\""
            case "\n", "\r\n", "\r": out += "\\n"
            case "\t": out += "\\t"
            default: out.append(ch)
            }
        }
        return out + "\""
    }
}

/// AX action names. Custom actions (NSAccessibilityCustomAction) are reported by AppKit as
/// "Name:Copy\nTarget:0x0\nSelector:(null)"; we show "Copy" and map it back when performing.
public enum AXActionName {
    public static func display(_ raw: String) -> String {
        guard raw.hasPrefix("Name:") else { return raw }
        let rest = raw.dropFirst(5)
        let name = rest.split(separator: "\n", maxSplits: 1, omittingEmptySubsequences: false).first ?? rest
        let trimmed = name.trimmingCharacters(in: .whitespaces)
        return trimmed.isEmpty ? raw : trimmed
    }

    /// The raw action string to perform for a requested name (raw, display, or case variant).
    public static func resolve(_ requested: String, available: [String]) -> String? {
        if available.contains(requested) { return requested }
        let lower = requested.lowercased()
        if let raw = available.first(where: { $0.lowercased() == lower }) { return raw }
        return available.first(where: { display($0).lowercased() == lower })
    }
}
