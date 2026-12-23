import Foundation

/// Which way of pressing works on the controls of an app. Accessibility goes first: it needs neither the pointer nor the
/// app in front. Some apps answer that they did it and do nothing. Nothing is ever pressed twice for that, but the next
/// press asked for on that control goes by the pointer; and once that has worked on two of a kind, the others start so.
public struct PressMemory: Sendable {
    public struct Control: Hashable, Sendable {
        /// The app and what it is in it, for the others like it.
        let kind: String
        let number: String

        /// `number`: the one the control has while its app runs.
        public init(app: String, pid: Int32, number: Int, role: String) {
            kind = "\(app)/\(role)"
            self.number = "\(pid)/\(number)"
        }
    }

    private var last: [Control: (pointer: Bool, answered: Bool)] = [:]
    /// By kind, the controls on which the pointer did what accessibility only said it had done.
    private var proved: [String: Set<Control>] = [:]

    public init() {}

    public func pointerFirst(_ control: Control) -> Bool {
        if let way = last[control] { return way.pointer == way.answered }
        return (proved[control.kind]?.count ?? 0) > 1
    }

    /// `answered`: the app showed something after it.
    public mutating func pressed(_ control: Control, byPointer: Bool, answered: Bool) {
        if byPointer, answered, last[control].map({ !$0.pointer && !$0.answered }) == true { proved[control.kind, default: []].insert(control) }
        last[control] = (byPointer, answered)
    }
}
