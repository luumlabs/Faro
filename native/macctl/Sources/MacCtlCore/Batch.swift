import Foundation

/// Whether the steps left of a batch still make sense after one of them. They were chosen on what the app showed before
/// any of them ran, and each is held to its own control (ControlMark); what none of them foresaw is something that
/// opened in between and takes what they send.
public enum Batch {
    /// What opened since the step before: a window, a sheet, a dialog, a menu, a popover.
    public struct Opened: Equatable, Sendable {
        /// The app, or its window, takes nothing else until this is answered.
        public var modal: Bool
        /// Whether the keyboard is in a text field of it; nil: it is not in it at all.
        public var writing: Bool?
        public init(modal: Bool, writing: Bool?) { self.modal = modal; self.writing = writing }
    }

    /// Where a step lands.
    public enum Next: Equatable, Sendable {
        case nowhere
        case element(inside: Bool)
        /// Text, for whatever holds the keyboard: a plan that opens a sheet and writes in it (⌘S, a name) is one.
        case text
        /// Any other key, for whatever holds the keyboard: in something nobody has read, it is a blind press.
        case key
        case point(covered: Bool)
        case menuBar

        /// Of a step that names no element and no point.
        public static func of(action: String, text: String?, key: String?) -> Next {
            switch action.lowercased() {
            case "wait": return .nowhere
            case "menu": return .menuBar
            case "type", "type_text", "paste": return (text ?? "").contains(where: \.isNewline) ? .key : .text
            case "key", "press_key": return key?.count == 1 ? .text : .key
            default: return .key
            }
        }
    }

    /// The window that shows what a step did: the one it worked in, unless another took the keyboard with it. Nil: the
    /// app's own shows it, because the step was on none, or it closed.
    public static func shows<W: Equatable>(worked: W?, keyboard before: W?, now: W?, open: [W]) -> W? {
        guard let worked, open.contains(worked), now == nil || now == before else { return nil }
        return worked
    }

    public static func goesOn(_ next: Next, after opened: Opened) -> Bool {
        switch next {
        case .nowhere: return true
        case .element(let inside): return inside || !opened.modal
        case .text: return opened.writing ?? !opened.modal
        case .key: return opened.writing == nil && !opened.modal
        case .point(let covered): return !covered && !opened.modal
        case .menuBar: return !opened.modal
        }
    }
}
