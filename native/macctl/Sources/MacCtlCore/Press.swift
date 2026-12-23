import Foundation

/// How a click on an element is made through accessibility, which reaches it whatever covers its window and moves
/// neither her pointer nor the app in front. Nil: only the pointer does that click.
public enum Press: Equatable, Sendable {
    case perform(String)
    /// A text field takes the caret. The press many of them offer is `AXConfirm`, their Return: it would send the form.
    case focus
    case select

    public static let textRoles: Set<String> = ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField", "AXSecureTextField"]

    /// `selectable` is asked only when nothing else would do.
    public static func of(button: String, count: Int, role: String?, actions: [String], selectable: () -> Bool) -> Press? {
        func offered(_ names: String...) -> Press? { names.first(where: actions.contains).map(Press.perform) }
        switch (button, count) {
        case ("left", 1):
            if let press = offered("AXPress", "AXPick") { return press }
            if textRoles.contains(role ?? "") { return .focus }
            return selectable() ? .select : nil
        case ("left", 2): return offered("AXOpen")
        case ("right", 1): return offered("AXShowMenu")
        default: return nil
        }
    }

    /// The same for a click on a point, where only what is pressed whole stands for it: on a map, a slider or a drawing
    /// it matters where the click falls.
    public static func at(role: String?, actions: [String]) -> Press? {
        if textRoles.contains(role ?? "") { return .focus }
        return whole.contains(role ?? "") && actions.contains("AXPress") ? .perform("AXPress") : nil
    }

    private static let whole: Set<String> = [
        "AXButton", "AXLink", "AXCheckBox", "AXRadioButton", "AXPopUpButton", "AXMenuButton", "AXMenuItem", "AXMenuBarItem",
        "AXDisclosureTriangle",
    ]
}
