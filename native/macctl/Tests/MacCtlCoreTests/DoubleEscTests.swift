import XCTest
@testable import MacCtlCore

final class DoubleEscTests: XCTestCase {
    func testOneEscIsHersAndTheSecondWithinASecondStops() {
        var esc = DoubleEsc()
        XCTAssertFalse(esc.down(at: 10))
        XCTAssertTrue(esc.down(at: 10.9))
        XCTAssertFalse(esc.down(at: 11), "the pair is spent: the next one is the first of another")
        XCTAssertFalse(esc.down(at: 12.5), "too late for the one before it")
        XCTAssertTrue(esc.down(at: 13.5))
    }

    func testAKeyHeldDownIsOnePress() {
        var esc = DoubleEsc()
        XCTAssertFalse(esc.down(at: 1))
        for tick in 1...8 { XCTAssertFalse(esc.down(repeated: true, at: 1 + Double(tick) / 10)) }
        XCTAssertTrue(esc.down(at: 1.95), "let go and pressed again")
    }

    func testWhatSheTypesBetweenThemMakesEachOneTheAppsOwn() {
        var esc = DoubleEsc()
        XCTAssertFalse(esc.down(at: 1))
        XCTAssertFalse(esc.down(38, at: 1.2))
        XCTAssertFalse(esc.down(at: 1.4))
        XCTAssertTrue(esc.down(at: 1.6))
    }
}
