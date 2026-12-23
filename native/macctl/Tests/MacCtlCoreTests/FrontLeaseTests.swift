import XCTest
@testable import MacCtlCore

/// What a background step brings forward goes behind again; where she goes herself, she stays (Front.watch).
final class FrontLeaseTests: XCTestCase {
    private let hers: Int32 = 10, pressed: Int32 = 20

    func testTheAppAStepBroughtForwardGivesTheFrontBack() {
        var lease = FrontLease()
        XCTAssertNil(lease.came(pressed, at: 100, hand: 60, age: 900), "nothing is being done")
        lease.hold(hers, at: 100)
        XCTAssertEqual(lease.came(pressed, at: 100.2, hand: 60, age: 900), hers)
        XCTAssertNil(lease.came(hers, at: 100.3, hand: 60, age: 900), "her own app coming back")
        lease.stepped(at: 101)
        XCTAssertEqual(lease.came(pressed, at: 101.9, hand: 60, age: 900), hers)
        XCTAssertNil(lease.came(pressed, at: 102.1, hand: 60, age: 900))
    }

    /// The next step can begin before the app that was in front is back in its place.
    func testTheNextStepDoesNotKeepTheAppThatIsGoingBack() {
        var lease = FrontLease()
        lease.hold(hers, at: 100)
        lease.stepped(at: 100.1)
        lease.hold(pressed, at: 100.2)
        XCTAssertNil(lease.came(hers, at: 100.3, hand: 60, age: 900))
        lease.stepped(at: 100.4)
        lease.hold(pressed, at: 110)
        XCTAssertEqual(lease.came(hers, at: 110.1, hand: 60, age: 900), pressed, "long after, the one in front is the one she has")
    }

    func testAnAppSheWentToOrThatIsStartingStaysInFront() {
        for (hand, age) in [(0.1, 900.0), (60, 1)] {
            var lease = FrontLease()
            lease.hold(hers, at: 100)
            XCTAssertNil(lease.came(pressed, at: 100.5, hand: hand, age: age))
            XCTAssertEqual(lease.came(30, at: 101, hand: 60, age: 900), pressed, "and it is the one kept from then on")
        }
        var lease = FrontLease()
        lease.hold(hers, at: 100)
        lease.end()
        XCTAssertNil(lease.came(pressed, at: 100.5, hand: 60, age: 900), "Faro brought it forward on purpose")
        lease.stepped(at: 100.6)
        XCTAssertNil(lease.came(30, at: 100.7, hand: 60, age: 900), "nor does the step that lets go of it take it up again")
    }

    func testWritingAndScrollingDoNotTakeHerToAnotherApp() {
        var clock = PresenceClock()
        clock.saw(hersAt: 100)
        clock.saw(hersAt: 109.9, staying: true)
        XCTAssertEqual(clock.idle(combined: 0.05, now: 110), 0.05, accuracy: 0.001)
        XCTAssertEqual(clock.hand(combined: 0.05, now: 110), 10, accuracy: 0.001)
        // Something the tap does not see (a gesture between two Spaces) can.
        XCTAssertEqual(clock.hand(combined: 0.1, now: 112), 0.1, accuracy: 0.001)

        for key in ["a", "ñ", " ", "7", "\u{8}", "\u{7f}"] { XCTAssertTrue(PresenceClock.writes(key.utf16.first, shortcut: false), key) }
        XCTAssertTrue(PresenceClock.writes(nil, shortcut: false), "an accent waiting for its letter")
        XCTAssertFalse(PresenceClock.writes("c".utf16.first, shortcut: true))
        for key in ["\r", "\u{3}", "\u{1b}", "\t", "\u{10}", "\u{f704}"] { XCTAssertFalse(PresenceClock.writes(key.utf16.first, shortcut: false)) }
    }
}
