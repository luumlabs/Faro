import XCTest
@testable import MacCtlCore

final class PressMemoryTests: XCTestCase {
    private func control(_ number: Int, app: String = "test.app") -> PressMemory.Control {
        PressMemory.Control(app: app, pid: 1, number: number, role: "AXButton")
    }

    /// Presses it the way the memory says, and says whether it was by the pointer.
    private func press(_ m: inout PressMemory, _ number: Int, answers: (_ byPointer: Bool) -> Bool) -> Bool {
        let pointer = m.pointerFirst(control(number))
        m.pressed(control(number), byPointer: pointer, answered: answers(pointer))
        return pointer
    }

    func testAPressThatShowedNothingGoesTheOtherWayWhenItIsAskedForAgain() {
        var m = PressMemory()
        XCTAssertFalse(press(&m, 7) { $0 })
        XCTAssertFalse(press(&m, 8) { _ in true }, "another control is not judged by it")
        XCTAssertTrue(press(&m, 7) { $0 })
        XCTAssertTrue(press(&m, 7) { $0 }, "and what worked stays")
        XCTAssertFalse(press(&m, 8) { _ in true })
    }

    func testWhatWorkedOnTwoOfAKindIsHowTheOthersStart() {
        var m = PressMemory()
        for number in [1, 1] { _ = press(&m, number) { $0 } }
        XCTAssertFalse(m.pointerFirst(control(3)), "one may be a button that shows nothing by itself")
        for number in [2, 2] { _ = press(&m, number) { $0 } }
        XCTAssertTrue(m.pointerFirst(control(3)))
        XCTAssertFalse(m.pointerFirst(control(3, app: "test.other")))
        // One of them the pointer does not work on goes back to accessibility.
        XCTAssertTrue(press(&m, 4) { !$0 })
        XCTAssertFalse(press(&m, 4) { !$0 })
        XCTAssertFalse(m.pointerFirst(control(4)))
    }

    /// «Copiar» shows nothing either way.
    func testAControlThatNeverShowsAnythingTeachesNothing() {
        var m = PressMemory()
        for number in [1, 1, 1, 1, 2, 2, 2, 2] { _ = press(&m, number) { _ in false } }
        XCTAssertFalse(m.pointerFirst(control(3)))
    }
}
