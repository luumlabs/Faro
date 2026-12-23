import XCTest
@testable import MacCtlCore

/// A step reaches the control that was read, or none.
final class ControlMarkTests: XCTestCase {
    private func text(_ s: String) -> TreeNode { TreeNode(ref: "", role: "AXStaticText", value: s) }
    private func row(_ texts: String..., more: Int = 0) -> TreeNode {
        TreeNode(ref: "31", role: "AXRow", children: texts.map { TreeNode(ref: "", role: "AXCell", children: [text($0)]) }, more: more)
    }
    private func button(_ title: String?, _ inside: [TreeNode] = []) -> TreeNode { TreeNode(ref: "7", role: "AXButton", title: title, children: inside) }
    private func mark(_ n: TreeNode) throws -> ControlMark { try XCTUnwrap(ControlMark(ControlLook(n), in: "4")) }
    private func holds(_ then: TreeNode, _ now: TreeNode) throws -> Bool { try mark(then).holds(ControlLook(now)) }

    func testARowOfAListThatMovedIsAnotherOne() throws {
        let marta = row("Marta Ruiz", "¿Vienes mañana?", "10:31")
        XCTAssertTrue(try holds(marta, marta))
        // The same element of the table, drawn again with whoever comes next.
        XCTAssertFalse(try holds(marta, row("Pedro Gómez", "¿Vienes mañana?", "10:31")))
        XCTAssertFalse(try holds(row("Pedido 1043", "Pendiente"), row("Pedido 1044", "Pendiente")))
    }

    func testAButtonThatBecameAnotherIsAnotherOne() throws {
        XCTAssertFalse(try holds(button("Siguiente"), button("Enviar")))
        XCTAssertFalse(try holds(button(nil, [text("12")]), button(nil, [text("13")])))
        XCTAssertTrue(try holds(button("Seguir  leyendo"), button("SEGUIR leyendo ")))
        // Its value and its state are not what it is.
        XCTAssertTrue(try holds(TreeNode(ref: "8", role: "AXCheckBox", title: "Urgente", value: "0"), TreeNode(ref: "8", role: "AXCheckBox", title: "Urgente", value: "1", focused: true)))
    }

    func testWhatIsWrittenInAFieldDoesNotMakeItAnother() throws {
        let field = { (value: String) in TreeNode(ref: "9", role: "AXTextArea", label: "Mensaje para Marta", value: value, children: [TreeNode(ref: "", role: "AXStaticText", value: value)]) }
        XCTAssertTrue(try holds(field("Hola"), field("Hola, ¿qué tal?")))
        XCTAssertFalse(try holds(field("Hola"), TreeNode(ref: "9", role: "AXTextArea", label: "Mensaje para Pedro", value: "Hola")))
        XCTAssertNil(ControlMark(ControlLook(TreeNode(ref: "9", role: "AXTextField", value: "Hola")), in: "4"))
        // In a row it is the name of the row (a file).
        let file = { (name: String) in TreeNode(ref: "5", role: "AXRow", children: [TreeNode(ref: "", role: "AXTextField", value: name)]) }
        XCTAssertFalse(try holds(file("factura.pdf"), file("contrato.pdf")))
    }

    func testAWindowOrAnUnnamedIconSaysNothingToHoldItTo() {
        XCTAssertNil(ControlMark(ControlLook(TreeNode(ref: "4", role: "AXWindow", title: "Carta — Editado")), in: "4"))
        XCTAssertNil(ControlMark(ControlLook(TreeNode(ref: "6", role: "AXTable", children: [row("Marta Ruiz")])), in: "4"))
        XCTAssertNil(ControlMark(ControlLook(button(nil)), in: "4"))
    }

    func testARowToldInOneLineIsTheSameOnceItIsInView() throws {
        let away = { (texts: String...) in
            var n = TreeNode(ref: "31", role: "AXRow")
            n.said = texts
            return n
        }
        let marta = away("Marta Ruiz", "¿Vienes mañana?", "10:31", "2 sin leer", "Fijada")
        XCTAssertEqual(StateText.line(marta), "[31] Row \"Marta Ruiz · ¿Vienes mañana? · 10:31 · 2 sin leer · Fijada\"")
        XCTAssertTrue(try holds(marta, row("Marta Ruiz", "¿Vienes mañana?", "10:31", "2 sin leer", "Fijada")))
        XCTAssertFalse(try holds(marta, row("Pedro Gómez", "¿Vienes mañana?", "10:31", "2 sin leer")))
    }

    func testOnlyWhatWasReadIsCompared() throws {
        // The reading was cut inside the row: what came after the cut was not read, and does not count.
        XCTAssertTrue(try holds(row("Marta Ruiz", more: 2), row("Marta Ruiz", "¿Vienes mañana?")))
        XCTAssertFalse(try holds(row("Marta Ruiz", more: 2), row("Pedro Gómez", "¿Vienes mañana?")))
        // The look before the step reaches so far: not knowing is no reason to stop.
        let short = ControlLook(row("Marta Ruiz", "¿Vienes mañana?"), visits: 2) { ($0, $0.children) }
        XCTAssertTrue(try mark(row("Marta Ruiz", "¿Vienes mañana?")).holds(short))
        XCTAssertFalse(short.whole)
    }

    func testAMarkTravelsAsText() throws {
        let m = try mark(row("Marta Ruiz", "10:31"))
        XCTAssertEqual(ControlMark(m.written), m)
        XCTAssertFalse(m.written.contains("Marta"), "nothing of what was read leaves the helper twice")
        for broken in ["", "4/AXRow/2", "4/AXRow/x/1z", "Marta"] { XCTAssertNil(ControlMark(broken)) }
    }
}
