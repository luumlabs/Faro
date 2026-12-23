import ApplicationServices
import MacCtlCore

/// What opens in an app while the steps of a batch run on it, and whether the next of them still goes (MacCtlCore/Batch).
@MainActor
struct Openings {
    private let c: Engine.Ctx
    private var shown: [CGWindowID: Bool] = [:]

    init(_ c: Engine.Ctx) {
        self.c = c
        shown = Self.onScreen(windows())
    }

    private func windows() -> [CGWindowInfo] { Windows.all(pid: c.pid).filter(\.shows) }
    private static func onScreen(_ windows: [CGWindowInfo]) -> [CGWindowID: Bool] {
        Dictionary(windows.map { ($0.id, $0.onScreen) }, uniquingKeysWith: { first, _ in first })
    }

    mutating func goesOn(_ step: Req, menuOpen: Bool) -> Bool {
        let now = windows()
        let ids = VisibleWindow.opened(before: shown, now: Self.onScreen(now))
        let new = now.filter { ids.contains($0.id) }
        guard !new.isEmpty else { shown = Self.onScreen(now); return true }
        let next = landing(step, among: new)
        // What opens during a pause is for the step after it to find.
        if next != .nowhere { shown = Self.onScreen(now) }
        return Batch.goesOn(next, after: opened(new, menuOpen: menuOpen))
    }

    private func landing(_ s: Req, among new: [CGWindowInfo]) -> Batch.Next {
        if let el = s.int("element").flatMap(c.reg.element) {
            // An item of the menu that opened, or something in the window that did.
            let inMenu = AXH.string(AXH.get(el, kAXRoleAttribute))?.hasPrefix("AXMenu") == true
            return .element(inside: inMenu || AXH.window(of: el).map { opens($0, new) } == true)
        }
        let points = [s.point(), s.point("from_x", "from_y"), s.point("to_x", "to_y")].compactMap { $0 }
        if !points.isEmpty { return .point(covered: points.contains { p in new.contains { $0.bounds.contains(p) } }) }
        return .of(action: s.string("action") ?? "", text: s.string("text"), key: s.string("key"))
    }

    private func opens(_ window: AXUIElement, _ new: [CGWindowInfo]) -> Bool {
        guard let frame = AXH.frame(window) else { return false }
        return new.contains { VisibleWindow.sameFrame($0.bounds, frame) }
    }

    private func opened(_ new: [CGWindowInfo], menuOpen: Bool) -> Batch.Opened {
        let (now, _) = AXH.multi(c.appEl, [kAXFocusedWindowAttribute, kAXFocusedUIElementAttribute])
        let dialog = AXH.element(now[0]).map { window in
            let (v, _) = AXH.multi(window, [kAXRoleAttribute, kAXModalAttribute])
            return (AXH.string(v[0]) == "AXSheet" || AXH.bool(v[1]) == true) && opens(window, new)
        } == true
        let focus = AXH.element(now[1])
        // A popover is a window of its own that the app does not call its focused one: the keyboard is in it all the same.
        let inside = focus.flatMap(Engine.center).map { p in new.contains { $0.bounds.contains(p) } } == true
        let modal = menuOpen || dialog
        let writing = focus.flatMap { AXH.string(AXH.get($0, kAXRoleAttribute)) }.map(Press.textRoles.contains) == true
        return Batch.Opened(modal: modal, writing: modal || inside ? writing : nil)
    }
}
