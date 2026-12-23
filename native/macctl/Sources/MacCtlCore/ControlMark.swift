import Foundation

/// What a control says of itself, for whoever reads it to tell it from the others: its name or, without one (a row, a
/// cell, an icon's button), the first texts in it.
public struct ControlLook: Sendable {
    public let role: String?
    public private(set) var said: [String] = []
    /// Nothing before the last of them was left unread.
    public private(set) var whole = true

    public static let enough = 4
    /// Known by what they are: a title of theirs is what is open in them now.
    static let places: Set<String> = ["AXApplication", "AXWindow", "AXSheet", "AXDrawer", "AXWebArea"]
    /// Known by their name alone: what is in them is a text somebody writes, or many things.
    static let holders: Set<String> = Press.textRoles.union([
        "AXTable", "AXOutline", "AXList", "AXGrid", "AXBrowser", "AXScrollArea", "AXSplitGroup", "AXTabGroup", "AXToolbar",
        "AXMenu", "AXMenuBar", "AXPopUpButton",
    ])

    /// `open` reads an element and gives what is in it; `visits`: how many it may read inside, for `enough` texts.
    public init<E>(_ root: E, visits: Int = .max, enough: Int = Self.enough, open: (E) -> (node: TreeNode, inside: [E])) {
        let (node, inside) = open(root)
        role = node.role
        if !node.said.isEmpty { said = Array(node.said.prefix(enough)); return }
        if let role, Self.places.contains(role) { return }
        if let name = Self.name(node) { said = [name]; return }
        if let role, Self.holders.contains(role) { return }
        var said: [String] = [], whole = true, left = visits
        func read(_ inside: [E], more: Int) {
            for element in inside {
                guard whole, said.count < enough else { return }
                guard left > 0 else { whole = false; return }
                left -= 1
                let (node, inside) = open(element)
                // A field in a row is how some lists write a name (Finder).
                if let text = Self.name(node) ?? (Press.textRoles.contains(node.role ?? "") ? TextUtil.nonEmpty(node.value) : nil) { said.append(text) }
                read(inside, more: node.more)
            }
            if more > 0, said.count < enough { whole = false }
        }
        read(inside, more: node.more)
        (self.said, self.whole) = (said, whole)
    }

    /// One read with everything in it.
    public init(_ node: TreeNode) { self.init(node) { ($0, $0.children) } }

    private static func name(_ n: TreeNode) -> String? {
        TextUtil.nonEmpty(n.title) ?? TextUtil.nonEmpty(n.label) ?? (n.role == "AXStaticText" ? TextUtil.nonEmpty(n.value) : nil)
    }

    public var line: String { TextUtil.truncate(said.joined(separator: " · "), 160) }
}

/// A control as it was when it was read, in a short mark. A number names an element of the app, and an app keeps the
/// same element for what it draws next in its place: the row of a list that moved, a button that became another. A step
/// carries the mark of what was chosen, and does nothing on a control that says something else by then.
public struct ControlMark: Equatable, Sendable {
    /// The number of the window it was in: where another like it is looked for once it is gone.
    public let window: String
    let role: String
    /// How many texts `digest` is of.
    let count: Int
    let digest: UInt64

    /// Nil: nothing it says tells it apart.
    public init?(_ look: ControlLook, in window: String) {
        guard let role = look.role, !look.said.isEmpty else { return nil }
        (self.window, self.role, count, digest) = (window, role, look.said.count, Self.digest(look.said))
    }

    /// As it travels with a reading and comes back with a step.
    public init?(_ written: String) {
        let parts = written.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
        guard parts.count == 4, let count = Int(parts[2]), let digest = UInt64(parts[3], radix: 36) else { return nil }
        (window, role, self.count, self.digest) = (parts[0], parts[1], count, digest)
    }
    public var written: String { "\(window)/\(role)/\(count)/\(String(digest, radix: 36))" }

    /// Whether a control still says what it said. When not all of its texts could be read, that is not known, and it does.
    public func holds(_ now: ControlLook) -> Bool {
        guard now.role == role else { return false }
        if now.said.count < count { return !now.whole }
        return Self.digest(Array(now.said.prefix(count))) == digest
    }

    /// The same for the same words, however they are spaced or capitalized.
    private static func digest(_ said: [String]) -> UInt64 {
        var h: UInt64 = 0xcbf2_9ce4_8422_2325
        func add(_ byte: UInt8) { h = (h ^ UInt64(byte)) &* 0x100_0000_01b3 }
        for text in said {
            text.lowercased().split(whereSeparator: \.isWhitespace).joined(separator: " ").precomposedStringWithCanonicalMapping.utf8.forEach(add)
            add(0x1f)
        }
        return h
    }
}
