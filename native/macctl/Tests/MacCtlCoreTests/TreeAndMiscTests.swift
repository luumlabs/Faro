import XCTest
@testable import MacCtlCore

final class TreeTests: XCTestCase {
    func button(_ ref: String, _ title: String) -> TreeNode {
        TreeNode(ref: ref, role: "AXButton", title: title, enabled: true, actions: ["AXPress"])
    }

    func testCollapsesSingleChildStructuralNodes() {
        let tree = TreeNode(ref: "w0", role: "AXWindow", title: "Doc", children: [
            TreeNode(ref: "w0/0", role: "AXGroup", children: [
                TreeNode(ref: "w0/0/0", role: "AXGroup", actions: ["AXShowMenu", "AXScrollToVisible"], children: [
                    button("w0/0/0/0", "Guardar"),
                ]),
            ]),
        ])
        let pruned = TreePruner.prune(tree)
        XCTAssertEqual(pruned.children.count, 1)
        XCTAssertEqual(pruned.children[0].ref, "w0/0/0/0")  // full raw path kept
        XCTAssertEqual(pruned.children[0].title, "Guardar")
    }

    func testKeepsGroupsWithTextOrMultipleChildren() {
        let tree = TreeNode(ref: "w0", role: "AXWindow", children: [
            TreeNode(ref: "w0/0", role: "AXGroup", label: "Toolbar", children: [button("w0/0/0", "A")]),
            TreeNode(ref: "w0/1", role: "AXGroup", children: [button("w0/1/0", "B"), button("w0/1/1", "C")]),
        ])
        let pruned = TreePruner.prune(tree)
        XCTAssertEqual(pruned.children.map(\.ref), ["w0/0", "w0/1"])
        XCTAssertEqual(pruned.children[1].children.count, 2)
    }

    func testDropsEmptyLeavesButKeepsInteractiveAndUnexpanded() {
        let tree = TreeNode(ref: "w0", role: "AXWindow", children: [
            TreeNode(ref: "w0/0", role: "AXGroup"),
            TreeNode(ref: "w0/1", role: "AXImage"),
            TreeNode(ref: "w0/2", role: "AXStaticText", value: ""),
            TreeNode(ref: "w0/3", role: "AXTextField"),  // empty field is still a target
            TreeNode(ref: "w0/4", role: "AXGroup", more: 7),  // depth-limited: keep
            TreeNode(ref: "w0/5", role: "AXStaticText", value: "Hola"),
        ])
        let pruned = TreePruner.prune(tree)
        XCTAssertEqual(pruned.children.map(\.ref), ["w0/3", "w0/4", "w0/5"])
    }

    func testMenuSeparatorsDropped() {
        let menu = TreeNode(ref: "m/3/0", role: "AXMenu", actions: ["AXCancel"], children: [
            TreeNode(ref: "m/3/0/0", role: "AXMenuItem", enabled: false, actions: ["AXCancel", "AXPress", "AXPick"]),
            TreeNode(ref: "m/3/0/1", role: "AXMenuItem", title: "Basic", value: "✓", enabled: true, actions: ["AXCancel", "AXPress", "AXPick"]),
            TreeNode(ref: "m/3/0/2", role: "AXMenuItem", title: "Full Screen", enabled: false, actions: ["AXPress"]),
        ])
        let pruned = TreePruner.prune(menu)
        XCTAssertEqual(pruned.children.map(\.ref), ["m/3/0/1", "m/3/0/2"])
    }

    func testRootNeverPruned() {
        let root = TreeNode(ref: "w0", role: "AXGroup")
        XCTAssertEqual(TreePruner.prune(root).ref, "w0")
    }

    func testLimitIsBreadthFirst() {
        let tree = TreeNode(ref: "w0", role: "AXWindow", children: [
            TreeNode(ref: "w0/0", role: "AXGroup", label: "L", children: [button("w0/0/0", "deep1"), button("w0/0/1", "deep2")]),
            button("w0/1", "top1"),
            button("w0/2", "top2"),
        ])
        XCTAssertEqual(tree.count, 6)
        let (limited, dropped) = TreePruner.limit([tree], max: 4)
        XCTAssertEqual(dropped, 2)
        XCTAssertEqual(limited[0].children.map(\.ref), ["w0/0", "w0/1", "w0/2"])
        XCTAssertEqual(limited[0].children[0].children.count, 0)
        XCTAssertEqual(limited[0].children[0].more, 2)
        let (same, none) = TreePruner.limit([tree], max: 100)
        XCTAssertEqual(none, 0)
        XCTAssertEqual(same, [tree])
    }

    func testLimitMatchesBreadthFirstPrefixAtEveryCutAcrossMultipleRoots() {
        // Uneven branches, several roots and nodes already clipped by the AX budget.
        func branch(_ id: String, width: Int, depth: Int) -> TreeNode {
            let children = depth == 0 ? [] : (0..<width).map { i in
                branch("\(id)/\(i)", width: (width + i + 1) % 5, depth: depth - 1)
            }
            return TreeNode(ref: id, children: children, more: depth % 3)
        }
        let roots = (0..<5).map { branch(String($0), width: $0, depth: 4) }
        func breadthFirst(_ nodes: [TreeNode]) -> [TreeNode] {
            var queue = nodes
            var i = 0
            while i < queue.count {
                let children = queue[i].children
                queue.append(contentsOf: children)
                i += 1
            }
            return queue
        }
        let all = breadthFirst(roots)
        for budget in -1...all.count + 1 {
            let (kept, dropped) = TreePruner.limit(roots, max: budget)
            let actual = breadthFirst(kept)
            let expected = all.prefix(max(0, budget))
            XCTAssertEqual(dropped, all.count - expected.count)
            XCTAssertEqual(actual.map(\.ref), expected.map(\.ref))
            for (node, source) in zip(actual, expected) {
                XCTAssertEqual(node.children.map(\.ref), source.children.prefix(node.children.count).map(\.ref))
                XCTAssertEqual(node.more + node.children.count, source.more + source.children.count)
            }
        }
        XCTAssertTrue(TreePruner.limit([], max: 0).roots.isEmpty)
    }

    func testWhatIsInViewIsKeptBeforeWhatIsScrolledAway() {
        func away(_ n: TreeNode) -> TreeNode { var n = n; n.away = true; return n }
        let tree = TreeNode(ref: "w", role: "AXWindow", children: [
            away(button("a", "arriba")), away(button("b", "abajo")),
            TreeNode(ref: "c", role: "AXGroup", children: [TreeNode(ref: "d", role: "AXGroup", children: [button("e", "a la vista")])]),
        ])
        let (kept, dropped) = TreePruner.limit([tree], max: 5)
        XCTAssertEqual(StateText.lines(kept[0]).map(\.id), ["w", "a", "c", "d", "e"])
        XCTAssertEqual([dropped, kept[0].more], [1, 1])
    }

    func testTheOutlineFitsInItsRoomAndSaysWhatItLeftOut() {
        let rows = (0..<200).map { TreeNode(ref: "\($0)", role: "AXRow", title: "Factura número \($0)") }
        let tree = TreeNode(ref: "w", role: "AXWindow", children: [TreeNode(ref: "t", role: "AXTable", title: "Facturas", children: rows), button("e", "Enviar")])
        let (kept, dropped) = TreePruner.limit([tree], max: 450, room: 1000)
        let text = StateText.lines(kept[0]).map(\.rendered).joined(separator: "\n")
        XCTAssertLessThan(text.utf16.count, 1000)
        XCTAssertGreaterThan(text.utf16.count, 900)
        XCTAssertTrue(text.hasSuffix("[e] Button \"Enviar\" (Press)"), "and it is not the end that is cut")
        XCTAssertEqual(kept[0].children[0].more, dropped)
    }

    func testAListIsSearchedFromWhatIsInView() {
        XCTAssertEqual(outward(from: 3...4, of: 8), [5, 2, 6, 1, 7, 0])
        XCTAssertEqual(outward(from: 0...1, of: 4), [2, 3])
        XCTAssertEqual(outward(from: 0...3, of: 4), [])
    }
}

final class JSONTests: XCTestCase {
    func testEscapingAndOrder() {
        let j: JSON = ["b": 1, "a": "x\"y\\z\n\u{01}é😀", "n": nil, "t": true, "arr": [1.5, 2.0]]
        XCTAssertEqual(j.serialized(), #"{"b":1,"a":"x\"y\\z\n\u0001é😀","n":null,"t":true,"arr":[1.5,2]}"#)
    }

    func testRoundTripsThroughFoundation() throws {
        let j: JSON = ["s": "tab\there \u{2028} ok", "d": 0.1, "neg": -3]
        let data = j.serialized().data(using: .utf8)!
        let obj = try JSONSerialization.jsonObject(with: data) as! [String: Any]
        XCTAssertEqual(obj["s"] as? String, "tab\there \u{2028} ok")
        XCTAssertEqual(obj["d"] as? Double, 0.1)
        XCTAssertEqual(obj["neg"] as? Int, -3)
    }

    func testNonFiniteBecomesNull() {
        XCTAssertEqual(JSON.double(.infinity).serialized(), "null")
        XCTAssertEqual(JSON.double(.nan).serialized(), "null")
    }

    func testErrorShape() {
        XCTAssertEqual(MacCtlError("denied", "no").json.serialized(), #"{"error":"no","code":"denied"}"#)
    }
}

final class SafetyAndMatchingTests: XCTestCase {
    func testDenyList() {
        let d = DenyList(env: " com.apple.Terminal, com.faro.* ,,com.apple.keychainaccess ")
        XCTAssertTrue(d.isDenied("com.apple.Terminal"))
        XCTAssertTrue(d.isDenied("COM.APPLE.TERMINAL"))
        XCTAssertTrue(d.isDenied("com.faro.desktop"))
        XCTAssertTrue(d.isDenied("com.apple.keychainaccess"))
        XCTAssertFalse(d.isDenied("com.apple.calculator"))
        XCTAssertFalse(d.isDenied(nil))
        XCTAssertFalse(DenyList(env: nil).isDenied("com.apple.Terminal"))
    }

    let apps = [
        AppRecord(name: "Calculator", bundleId: "com.apple.calculator", pid: 100),
        AppRecord(name: "Visual Studio Code", bundleId: "com.microsoft.VSCode", pid: 200),
        AppRecord(name: "Calculadora Helper", bundleId: "x.helper", pid: 300, regular: false),
        AppRecord(name: "Música", bundleId: "com.apple.Music", pid: 400),
        AppRecord(name: "TextEdit", bundleId: "com.apple.TextEdit", pid: 500),
    ]

    func testFastPIDLookupKeepsMatcherSyntax() {
        XCTAssertEqual(AppMatcher.pid(" 00200\n"), 200)
        XCTAssertEqual(AppMatcher.match(" 00200\n", in: apps)?.pid, 200)
        for invalid in ["", "  ", "+200", "-200", "２00", "200.app", "4294967296", "20 0"] {
            XCTAssertNil(AppMatcher.pid(invalid), invalid)
        }
    }

    func testAppMatcher() {
        XCTAssertEqual(AppMatcher.match("calculator", in: apps)?.pid, 100)
        XCTAssertEqual(AppMatcher.match("com.apple.Calculator", in: apps)?.pid, 100)
        XCTAssertEqual(AppMatcher.match("Calculator.app", in: apps)?.pid, 100)
        XCTAssertEqual(AppMatcher.match("/System/Applications/Calculator.app", in: apps)?.pid, 100)
        XCTAssertEqual(AppMatcher.match("200", in: apps)?.pid, 200)
        XCTAssertEqual(AppMatcher.match("Musica", in: apps)?.pid, 400)
        XCTAssertEqual(AppMatcher.match("visual studio", in: apps)?.pid, 200)  // unique prefix
        XCTAssertNil(AppMatcher.match("visual studio", in: apps, allowPrefix: false))
        XCTAssertNil(AppMatcher.match("te", in: apps))  // too short for prefix
        XCTAssertNil(AppMatcher.match("Safari", in: apps))
        XCTAssertNil(AppMatcher.match("  ", in: apps))
    }
}

final class ActionNameTests: XCTestCase {
    let raw = ["AXPress", "AXShowMenu", "Name:Copy\nTarget:0x0\nSelector:(null)", "Name:Move previous\nTarget:0x0\nSelector:(null)"]

    func testDisplay() {
        XCTAssertEqual(raw.map(AXActionName.display), ["AXPress", "AXShowMenu", "Copy", "Move previous"])
        XCTAssertEqual(AXActionName.display("Name:"), "Name:")
    }

    func testResolve() {
        XCTAssertEqual(AXActionName.resolve("AXPress", available: raw), "AXPress")
        XCTAssertEqual(AXActionName.resolve("axshowmenu", available: raw), "AXShowMenu")
        XCTAssertEqual(AXActionName.resolve("copy", available: raw), raw[2])
        XCTAssertEqual(AXActionName.resolve("Move previous", available: raw), raw[3])
        XCTAssertNil(AXActionName.resolve("AXConfirm", available: raw))
    }
}
