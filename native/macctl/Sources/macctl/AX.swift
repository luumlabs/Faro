import AppKit
import ApplicationServices
import MacCtlCore

/// Accessibility helpers. Every call goes through the messaging timeout configured in
/// `AXH.prepare`, so an unresponsive app costs at most ~1.5s per call.
enum AXH {
    static let messagingTimeout: Float = 1.5
    static let valueLimit = 200

    // MARK: Setup

    static func setGlobalTimeout() {
        AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), messagingTimeout)
    }

    /// Application element for `pid` with the messaging timeout applied.
    static func appElement(_ pid: pid_t) -> AXUIElement {
        setGlobalTimeout()
        let el = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(el, messagingTimeout)
        return el
    }

    /// Asks an app made with Chromium to show its pages to accessibility, which it does a moment later. False: they
    /// already are, or it has none.
    static func askForPages(_ app: AXUIElement, appName: String, chromium: Bool) throws -> Bool {
        let (current, readErr) = copy(app, "AXManualAccessibility")
        try checkResponsive(readErr, app: appName)  // fail fast on a hung app
        // Electron takes this one, and may not say that it has it; the browsers take the other.
        var asked = bool(current) != true && set(app, "AXManualAccessibility", kCFBooleanTrue) == .success
        if chromium, bool(get(app, "AXEnhancedUserInterface")) != true {
            asked = set(app, "AXEnhancedUserInterface", kCFBooleanTrue) == .success || asked
        }
        return asked
    }

    /// Performs an action and waits for the app to be free, which is not to wait for its answer: one that opens a dialog
    /// may only answer when that is closed. Not answered (`cannotComplete`) is done, or under way: asked again it would
    /// be done twice.
    @discardableResult
    static func perform(_ el: AXUIElement, _ action: String) -> AXError {
        AXUIElementSetMessagingTimeout(el, 0.4)
        let err = AXUIElementPerformAction(el, action as CFString)
        AXUIElementSetMessagingTimeout(el, 0)
        if err == .cannotComplete { for _ in 0..<2 where copy(el, kAXRoleAttribute).1 != .cannotComplete { break } }
        return err
    }

    // MARK: Attribute access

    static func copy(_ el: AXUIElement, _ attr: String) -> (AnyObject?, AXError) {
        var v: CFTypeRef?
        let err = AXUIElementCopyAttributeValue(el, attr as CFString, &v)
        return (err == .success ? v : nil, err)
    }

    static func get(_ el: AXUIElement, _ attr: String) -> AnyObject? { copy(el, attr).0 }

    /// Fetches several attributes in one IPC round trip. Missing attributes come back nil.
    static func multi(_ el: AXUIElement, _ attrs: [String]) -> ([AnyObject?], AXError) {
        var out: CFArray?
        let err = AXUIElementCopyMultipleAttributeValues(
            el, attrs as CFArray, AXCopyMultipleAttributeOptions(rawValue: 0), &out)
        if err == .success, let arr = out as? [AnyObject] {
            var res: [AnyObject?] = arr.map { isErrorValue($0) ? nil : $0 }
            while res.count < attrs.count { res.append(nil) }
            return (res, .success)
        }
        if err == .cannotComplete { return (Array(repeating: nil, count: attrs.count), err) }
        // Some elements reject batched reads; fall back to one call per attribute.
        var res: [AnyObject?] = []
        var firstErr = AXError.success
        for a in attrs {
            let (v, e) = copy(el, a)
            if e == .cannotComplete { return (Array(repeating: nil, count: attrs.count), e) }
            if firstErr == .success, e != .success, e != .noValue, e != .attributeUnsupported { firstErr = e }
            res.append(v)
        }
        let anyValue = res.contains { $0 != nil }
        return (res, anyValue ? .success : (firstErr == .success ? err : firstErr))
    }

    static func isErrorValue(_ v: AnyObject) -> Bool {
        if v is NSNull { return true }
        if CFGetTypeID(v) == AXValueGetTypeID() { return AXValueGetType(v as! AXValue) == .axError }
        return false
    }

    static func string(_ v: AnyObject?) -> String? {
        guard let v else { return nil }
        let t = CFGetTypeID(v)
        if t == CFStringGetTypeID() { return (v as! CFString) as String }
        if t == CFAttributedStringGetTypeID() { return CFAttributedStringGetString((v as! CFAttributedString)) as String }
        return nil
    }

    static func bool(_ v: AnyObject?) -> Bool? {
        guard let v else { return nil }
        let t = CFGetTypeID(v)
        if t == CFBooleanGetTypeID() { return CFBooleanGetValue((v as! CFBoolean)) }
        if t == CFNumberGetTypeID() { return (v as! NSNumber).intValue != 0 }
        return nil
    }

    /// Stringifies an AXValue-ish attribute for display.
    static func stringify(_ v: AnyObject?) -> String? {
        guard let v else { return nil }
        if let s = string(v) { return s }
        let t = CFGetTypeID(v)
        if t == CFBooleanGetTypeID() { return CFBooleanGetValue((v as! CFBoolean)) ? "true" : "false" }
        if t == CFNumberGetTypeID() { return (v as! NSNumber).stringValue }
        if t == CFURLGetTypeID() { return ((v as! CFURL) as URL).absoluteString }
        if t == CFDateGetTypeID() { return ISO8601DateFormatter().string(from: (v as! CFDate) as Date) }
        if t == AXValueGetTypeID() {
            let ax = v as! AXValue
            switch AXValueGetType(ax) {
            case .cgPoint:
                var p = CGPoint.zero
                if AXValueGetValue(ax, .cgPoint, &p) { return "\(JSON.format(round1(p.x))),\(JSON.format(round1(p.y)))" }
            case .cgSize:
                var s = CGSize.zero
                if AXValueGetValue(ax, .cgSize, &s) { return "\(JSON.format(round1(s.width)))x\(JSON.format(round1(s.height)))" }
            case .cgRect:
                var r = CGRect.zero
                if AXValueGetValue(ax, .cgRect, &r) {
                    return "\(JSON.format(round1(r.origin.x))),\(JSON.format(round1(r.origin.y))) \(JSON.format(round1(r.width)))x\(JSON.format(round1(r.height)))"
                }
            case .cfRange:
                var r = CFRange()
                if AXValueGetValue(ax, .cfRange, &r) { return "\(r.location)+\(r.length)" }
            default: break
            }
        }
        return nil
    }

    static func element(_ v: AnyObject?) -> AXUIElement? {
        guard let v, CFGetTypeID(v) == AXUIElementGetTypeID() else { return nil }
        return (v as! AXUIElement)
    }

    static func elements(_ v: AnyObject?) -> [AXUIElement] {
        guard let v else { return [] }
        if let one = element(v) { return [one] }
        guard let arr = v as? [AnyObject] else { return [] }
        return arr.compactMap { element($0) }
    }

    static func children(_ el: AXUIElement) -> [AXUIElement] {
        elements(get(el, kAXChildrenAttribute))
    }

    /// What an app has at a point of the screen, whatever other apps cover it.
    static func hit(_ app: AXUIElement, at p: CGPoint) -> AXUIElement? {
        var hit: AXUIElement?
        return AXUIElementCopyElementAtPosition(app, Float(p.x), Float(p.y), &hit) == .success ? hit : nil
    }

    /// Whether an element is another or is somewhere in it.
    static func within(_ inner: AXUIElement, _ outer: AXUIElement, levels: Int = 8) -> Bool {
        var node: AXUIElement? = inner
        for _ in 0...levels {
            guard let n = node else { return false }
            if CFEqual(n, outer) { return true }
            node = element(get(n, kAXParentAttribute))
        }
        return false
    }

    /// The window an element is in: the sheet it is on, which is a window of its own, rather than the one below.
    static func window(of el: AXUIElement) -> AXUIElement? {
        if ["AXWindow", "AXSheet", "AXDrawer"].contains(string(get(el, kAXRoleAttribute)) ?? "") { return el }
        return element(get(el, kAXTopLevelUIElementAttribute)) ?? element(get(el, kAXWindowAttribute))
    }

    static func point(_ v: AnyObject?) -> CGPoint? {
        guard let v, CFGetTypeID(v) == AXValueGetTypeID() else { return nil }
        var p = CGPoint.zero
        return AXValueGetValue(v as! AXValue, .cgPoint, &p) ? p : nil
    }

    static func size(_ v: AnyObject?) -> CGSize? {
        guard let v, CFGetTypeID(v) == AXValueGetTypeID() else { return nil }
        var s = CGSize.zero
        return AXValueGetValue(v as! AXValue, .cgSize, &s) ? s : nil
    }

    static func frame(_ el: AXUIElement) -> CGRect? {
        let (vals, _) = multi(el, [kAXPositionAttribute, kAXSizeAttribute])
        guard let p = point(vals[0]), let s = size(vals[1]) else { return nil }
        return CGRect(origin: p, size: s)
    }

    static func titleButtonFrames(_ window: AXUIElement) -> [CGRect] {
        let (buttons, _) = multi(window, [kAXCloseButtonAttribute, kAXMinimizeButtonAttribute, kAXZoomButtonAttribute])
        return buttons.compactMap { element($0).flatMap(frame) }
    }

    static func actions(_ el: AXUIElement) -> [String] {
        var names: CFArray?
        guard AXUIElementCopyActionNames(el, &names) == .success, let arr = names as? [String] else { return [] }
        return arr
    }

    static func isSettable(_ el: AXUIElement, _ attr: String) -> Bool {
        var settable = DarwinBoolean(false)
        return AXUIElementIsAttributeSettable(el, attr as CFString, &settable) == .success && settable.boolValue
    }

    @discardableResult
    static func set(_ el: AXUIElement, _ attr: String, _ value: AnyObject) -> AXError {
        AXUIElementSetAttributeValue(el, attr as CFString, value)
    }

    // MARK: Node info

    /// What is drawn over its window, wherever it reaches.
    static let surfaces: Set<String> = ["AXSheet", "AXPopover", "AXDrawer", "AXMenu"]

    static let infoAttrs: [String] = [
        "AXRole", "AXSubrole", "AXTitle", "AXDescription", "AXValue", "AXPlaceholderValue",
        "AXEnabled", "AXFocused", "AXPosition", "AXSize", "AXIdentifier", "AXChildren",
        "AXMenuItemMarkChar",
    ]

    /// Roles whose visible label often lives in a separate AXTitleUIElement.
    static let labelledRoles: Set<String> = [
        "AXTextField", "AXTextArea", "AXComboBox", "AXPopUpButton", "AXCheckBox", "AXSlider",
        "AXSecureTextField", "AXIncrementor", "AXDateField", "AXColorWell",
    ]

    struct Fetched {
        var node: TreeNode
        var children: [AXUIElement]
        var error: AXError
    }

    /// `reached`: the element was come to from its parent in a crawl, which read that parent and found it open: only
    /// the element itself can be private then, and its ancestors are not asked again for every node of the tree.
    static func fetch(_ el: AXUIElement, ref: String, withActions: Bool = true, reached: Bool = false) -> Fetched {
        let (v, err) = multi(el, infoAttrs)
        var n = TreeNode(ref: ref)
        if err == .cannotComplete { return Fetched(node: n, children: [], error: err) }
        n.role = string(v[0])
        n.subrole = string(v[1])
        n.title = string(v[2]).map { TextUtil.truncate($0, valueLimit) }
        n.label = string(v[3]).map { TextUtil.truncate($0, valueLimit) }
        if n.subrole != "AXSecureTextField" && n.role != "AXSecureTextField" {
            n.value = stringify(v[4]).map { TextUtil.truncate($0, valueLimit) }
        }
        n.placeholder = string(v[5]).map { TextUtil.truncate($0, valueLimit) }
        n.enabled = bool(v[6])
        n.focused = bool(v[7])
        if let p = point(v[8]), let s = size(v[9]) {
            n.frame = Frame(x: Double(p.x), y: Double(p.y), w: Double(s.width), h: Double(s.height))
        }
        n.identifier = string(v[10])
        let kids = elements(v[11])
        if n.value == nil, let mark = TextUtil.nonEmpty(string(v[12])) { n.value = mark }  // menu checkmark
        if withActions { n.actions = actions(el).map(AXActionName.display) }
        if TextUtil.nonEmpty(n.title) == nil, TextUtil.nonEmpty(n.label) == nil,
           let role = n.role, labelledRoles.contains(role),
           let titleEl = element(get(el, "AXTitleUIElement"))
        {
            let (tv, _) = multi(titleEl, ["AXValue", "AXTitle", "AXDescription"])
            n.label = (string(tv[0]) ?? string(tv[1]) ?? string(tv[2])).map { TextUtil.truncate($0, valueLimit) }
        }
        if PrivateInput.shared.contains(el, itself: reached) {
            n.value = "[private input]"; n.title = nil; n.label = "Private field"; n.placeholder = nil
            n.subrole = "AXSecureTextField"
            return Fetched(node: n, children: [], error: err)
        }
        return Fetched(node: n, children: kids, error: err)
    }

    // MARK: Errors

    static func checkResponsive(_ err: AXError, app: String) throws {
        if err == .cannotComplete {
            throw MacCtlError(ErrorCode.appNotResponding, "\(app) did not answer accessibility requests within \(messagingTimeout)s")
        }
        if err == .apiDisabled {
            throw MacCtlError(ErrorCode.noAccessibility, Perm.accessibilityHint)
        }
    }

    static func describe(_ err: AXError) -> String {
        switch err {
        case .success: return "success"
        case .failure: return "failure"
        case .illegalArgument: return "illegal argument"
        case .invalidUIElement: return "element no longer exists"
        case .invalidUIElementObserver: return "invalid observer"
        case .cannotComplete: return "app did not respond in time"
        case .attributeUnsupported: return "attribute unsupported"
        case .actionUnsupported: return "action unsupported"
        case .notificationUnsupported: return "notification unsupported"
        case .notImplemented: return "not implemented by the app"
        case .notificationAlreadyRegistered: return "notification already registered"
        case .notificationNotRegistered: return "notification not registered"
        case .apiDisabled: return "accessibility API disabled (no permission)"
        case .noValue: return "no value"
        case .parameterizedAttributeUnsupported: return "parameterized attribute unsupported"
        case .notEnoughPrecision: return "not enough precision"
        @unknown default: return "AXError \(err.rawValue)"
        }
    }
}

// MARK: - Tree crawl

struct CrawlLimits {
    var maxDepth: Int
    var maxVisits: Int
    var deadline: Date
    var outputLimit: Int? = nil
    /// Until when a search may look through the rows of long lists that are out of view.
    var search: Date? = nil
}

final class RawNode {
    var node: TreeNode
    var childElements: [AXUIElement]
    var kids: [RawNode] = []
    /// Rows out of view: those that are told in one line, and how many are not read.
    var rows: [ElementKey: TreeNode] = [:]
    var away = 0
    init(_ node: TreeNode, _ children: [AXUIElement] = []) {
        self.node = node
        childElements = children
    }

    func toTree() -> TreeNode {
        var n = node
        n.children = kids.map { $0.toTree() }
        n.more = away + childElements.count - kids.count
        return n
    }
}

struct CrawlResult {
    var root: TreeNode
    var visited: Int
    var away: Int
    var truncated: Bool
    var warning: String?
}

enum Crawler {
    private static let longList = 40

    /// Leaves a long list with the rows in view and what is no row of it (its headings). A search has the others too,
    /// each in one line, from the nearest to what is in view and while there is time.
    private static func shorten(_ list: RawNode, _ element: AXUIElement, search: Date?, idFor: (AXUIElement) -> String) {
        let children = list.childElements
        guard children.count > longList else { return }
        let rows: String?, shown: String
        switch list.node.role {
        case "AXTable", "AXOutline": (rows, shown) = (kAXRowsAttribute, kAXVisibleRowsAttribute)
        case "AXList", "AXGrid": (rows, shown) = (nil, kAXVisibleChildrenAttribute)
        default: return
        }
        let inView = Set(AXH.elements(AXH.get(element, shown)).map(ElementKey.init))
        let every = rows.map { Set(AXH.elements(AXH.get(element, $0)).map(ElementKey.init)) }
        let keys = children.map(ElementKey.init)
        guard let first = keys.firstIndex(where: inView.contains), let last = keys.lastIndex(where: inView.contains) else { return }
        func isAway(_ i: Int) -> Bool { !inView.contains(keys[i]) && every?.contains(keys[i]) != false }
        if let search {
            for i in outward(from: first...last, of: children.count) where isAway(i) && Date() < search {
                let look = ControlLook(children[i], visits: 16, enough: 16) { el in
                    let f = AXH.fetch(el, ref: "", withActions: false, reached: true)
                    return (f.node, f.children)
                }
                var row = TreeNode(ref: idFor(children[i]), role: look.role)
                row.said = look.said
                row.away = true
                list.rows[keys[i]] = row
            }
        }
        list.childElements = children.indices.filter { !isAway($0) || list.rows[keys[$0]] != nil }.map { children[$0] }
        list.away = children.count - list.childElements.count
    }

    /// In ReadingOrder, so that a limit leaves out what is not in view, and then the deep detail.
    /// Bare single-child structural containers do not consume depth (they get collapsed later).
    /// `idFor` names each node by a stable element id (the resident engine's registry).
    static func crawl(_ rootEl: AXUIElement, limits: CrawlLimits, appName: String, idFor: (AXUIElement) -> String) throws -> CrawlResult {
        let first = AXH.fetch(rootEl, ref: idFor(rootEl))
        try AXH.checkResponsive(first.error, app: appName)
        if first.error == .invalidUIElement {
            throw MacCtlError(ErrorCode.refNotFound, "that window or menu of \(appName) has closed; read the app state again")
        }
        let root = RawNode(first.node, first.children)
        // `view`: the part of the window that shows what is in the node.
        var order = ReadingOrder<(RawNode, depth: Int, level: Int, view: CGRect)>()
        order.add((root, 0, 0, first.node.frame?.rect ?? .infinite), away: false)
        var visited = 1
        var away = 0
        var truncated = false
        var stalls = 0
        var warning: String?

        crawl: while let (raw, depth, level, view) = order.take() {
            if raw.childElements.isEmpty { continue }
            // Depth cut: children stay unexpanded and are reported via `more`.
            if depth >= limits.maxDepth || level >= 64 { continue }
            // Each labelled leaf survives pruning. If this is the last open
            // branch, a root plus that many leaves can fill the entire output.
            // Stop before asking AX for hundreds of siblings just to discard them.
            var labelledLeaves = 0
            for (i, childEl) in raw.childElements.enumerated() {
                if let row = raw.rows[ElementKey(el: childEl)] {
                    raw.kids.append(RawNode(row))
                    continue
                }
                if visited >= limits.maxVisits {
                    truncated = true
                    warning = warning ?? "node limit reached"
                    break crawl
                }
                if Date() > limits.deadline {
                    truncated = true
                    warning = "time budget exhausted; tree is partial"
                    break crawl
                }
                let f = AXH.fetch(childEl, ref: idFor(childEl), reached: true)
                visited += 1
                if f.error == .cannotComplete {
                    stalls += 1
                    if stalls >= 3 {
                        truncated = true
                        warning = "\(appName) stopped answering accessibility requests; tree is partial"
                        break crawl
                    }
                }
                let child = RawNode(f.node, f.children)
                raw.kids.append(child)
                shorten(child, childEl, search: limits.search, idFor: idFor)
                away += child.away
                let frame = f.node.frame?.rect ?? .zero
                let surface = AXH.surfaces.contains(f.node.role ?? "")
                // One that does not say where it is, is where what it is in is.
                child.node.away = !surface && (frame.isEmpty ? raw.node.away : !frame.intersects(view))
                if f.children.isEmpty {
                    if let limit = limits.outputLimit, order.isEmpty, raw.childElements.count >= limit,
                       TreePruner.hasText(f.node), !child.node.away {
                        labelledLeaves += 1
                        if labelledLeaves >= limit - 1, i + 1 < raw.childElements.count {
                            truncated = true
                            break crawl // RawNode.toTree accounts for all unvisited siblings in "more".
                        }
                    }
                    continue
                }
                let collapsible = TreePruner.isCollapsibleCandidate(
                    role: f.node.role, hasText: TreePruner.hasText(f.node), childCount: f.children.count)
                let shows = frame.isEmpty ? view : surface ? frame : f.node.role == "AXScrollArea" ? view.intersection(frame) : view
                order.add((child, collapsible ? depth : depth + 1, level + 1, shows), away: child.node.away)
            }
        }
        return CrawlResult(root: root.toTree(), visited: visited, away: away, truncated: truncated, warning: warning)
    }
}
