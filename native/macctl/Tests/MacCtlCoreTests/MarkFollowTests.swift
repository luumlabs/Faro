import CoreGraphics
import XCTest
@testable import MacCtlCore

final class MarkFollowTests: XCTestCase {
    private let window = CGRect(x: 100, y: 80, width: 800, height: 600)
    private let page = CGRect(x: 100, y: 160, width: 800, height: 520)
    private let button = CGRect(x: 300, y: 400, width: 90, height: 24)

    private func on(_ frame: CGRect? = nil, use: MarkFollow.Use = .press, clip: CGRect? = nil, focused: Bool = false, text: Int? = nil) -> MarkFollow {
        var f = MarkFollow(use: use, at: 0)
        f.moved(window, at: 0)
        XCTAssertNil(f.saw(.init(window: window, frame: frame ?? button, clip: clip, focused: focused, text: text), at: 0))
        return f
    }

    func testItGoesWithItsWindowBeforeTheAppAnswers() {
        var f = on()
        XCTAssertEqual(f.rect, button)
        f.moved(window.offsetBy(dx: 37, dy: -12), at: 1)
        XCTAssertEqual(f.rect, button.offsetBy(dx: 37, dy: -12))
        // An answer from before the move says the place inside the window, not where it is now.
        XCTAssertNil(f.saw(.init(window: window, frame: button), at: 1.01))
        XCTAssertEqual(f.rect, button.offsetBy(dx: 37, dy: -12))
    }

    func testItLooksOftenOnlyWhileSomethingMoves() {
        var f = on()
        XCTAssertLessThanOrEqual(f.pace(at: 0.1).control, 1 / 60)
        XCTAssertGreaterThan(f.pace(at: 5).window, 0.04)
        f.moved(window, at: 6)
        XCTAssertGreaterThan(f.pace(at: 6).window, 0.04, "a window that stays where it was wakes nothing")
        f.moved(window.offsetBy(dx: 1, dy: 0), at: 6.1)
        XCTAssertLessThan(f.pace(at: 6.2).window, 0.01)
        f.stir(at: 9)
        XCTAssertLessThan(f.pace(at: 9.1).window, 0.01)
    }

    func testItFollowsThePageAndWaitsOutOfSightUntilTheControlIsBack() {
        var f = on(clip: page)
        XCTAssertNil(f.saw(.init(window: window, frame: button.offsetBy(dx: 0, dy: -200), clip: page), at: 1))
        XCTAssertEqual(f.rect, button.offsetBy(dx: 0, dy: -200))
        // Half of it under the edge of the page: only the half that is seen.
        XCTAssertNil(f.saw(.init(window: window, frame: button.offsetBy(dx: 0, dy: -252), clip: page), at: 1.1))
        XCTAssertEqual(f.rect, CGRect(x: 300, y: 160, width: 90, height: 12))
        // Over the browser's own bar it would point at something else.
        XCTAssertNil(f.saw(.init(window: window, frame: button.offsetBy(dx: 0, dy: -300), clip: page), at: 1.2))
        XCTAssertNil(f.rect)
        XCTAssertNil(f.saw(.init(window: window, frame: button.offsetBy(dx: 0, dy: -300), clip: page), at: 60))
        XCTAssertNil(f.saw(.init(window: window, frame: button, clip: page), at: 61))
        XCTAssertEqual(f.rect, button)
    }

    func testItWaitsBehindAnotherWindowAndWhileItsOwnIsMinimised() {
        var f = on()
        f.cover(true)
        XCTAssertNil(f.rect)
        XCTAssertEqual(f.spot, button)
        XCTAssertNil(f.button(down: true, at: CGPoint(x: 320, y: 410), now: 1), "that click was for the window over it")
        f.cover(false)
        f.moved(nil, at: 2)
        XCTAssertNil(f.rect)
        f.moved(window, at: 3)
        XCTAssertEqual(f.rect, button)
    }

    func testTheControlIsGoneOnceAndNotWhileThePageDrawsItAgain() {
        var f = on()
        XCTAssertNil(f.saw(nil, at: 1))
        XCTAssertNil(f.saw(nil, at: 1.2))
        XCTAssertNil(f.saw(.init(window: window, frame: button), at: 1.3))
        XCTAssertNil(f.saw(nil, at: 2))
        XCTAssertEqual(f.saw(nil, at: 2.6), .gone)
        XCTAssertNil(f.saw(nil, at: 3.6))
    }

    func testPressingIsLettingGoOverIt() {
        var f = on()
        let inside = CGPoint(x: 340, y: 412), outside = CGPoint(x: 600, y: 412)
        XCTAssertNil(f.button(down: true, at: outside, now: 1))
        XCTAssertNil(f.button(down: false, at: inside, now: 1.1))
        XCTAssertNil(f.button(down: true, at: inside, now: 2))
        XCTAssertNil(f.button(down: false, at: outside, now: 2.1), "she thought better of it")
        XCTAssertNil(f.button(down: true, at: inside, now: 3))
        XCTAssertEqual(f.button(down: false, at: inside, now: 3.1), .done)
        XCTAssertNil(f.button(down: true, at: inside, now: 4))
        XCTAssertNil(f.saw(nil, at: 5), "what it closed is not a control that went")
        XCTAssertNil(f.saw(nil, at: 9))
        var menu = on(use: .open)
        XCTAssertEqual(menu.button(down: true, at: inside, now: 1), .done, "a menu opens when the button goes down")
    }

    func testTheKeyboardPressesItToo() {
        var f = on()
        XCTAssertNil(f.key(enter: true, space: false, now: 1), "the focus is elsewhere")
        var focused = on(focused: true)
        XCTAssertEqual(focused.key(enter: false, space: true, now: 1), .done)
    }

    func testAFieldIsDoneWhenSheHasWrittenInIt() {
        let inside = CGPoint(x: 340, y: 412)
        var f = on(use: .write(secret: false), text: 0)
        XCTAssertNil(f.button(down: true, at: inside, now: 1))
        XCTAssertNil(f.button(down: false, at: inside, now: 1.1), "going into it is not filling it in")
        func look(_ text: Int?, focused: Bool = true) -> MarkFollow.Look { .init(window: window, frame: button, focused: focused, text: text) }
        XCTAssertNil(f.saw(look(0), at: 1.2))
        XCTAssertNil(f.key(enter: true, space: false, now: 1.3))
        XCTAssertNil(f.saw(look(7), at: 2))
        XCTAssertNil(f.saw(look(8), at: 4))
        XCTAssertNil(f.saw(look(8), at: 6.4))
        XCTAssertEqual(f.saw(look(8), at: 6.6), .done)

        var entered = on(use: .write(secret: false), focused: true, text: 0)
        XCTAssertNil(entered.saw(look(7), at: 1))
        XCTAssertEqual(entered.key(enter: true, space: false, now: 1.1), .done)

        var left = on(use: .write(secret: false), focused: true, text: 0)
        XCTAssertNil(left.saw(look(7), at: 1))
        XCTAssertEqual(left.saw(look(7, focused: false), at: 1.2), .done)

        // Nobody reads a password: she is done with it when she leaves it.
        var secret = on(use: .write(secret: true), focused: true)
        XCTAssertNil(secret.saw(look(nil), at: 1))
        XCTAssertEqual(secret.saw(look(nil, focused: false), at: 9), .done)
    }

    func testTheLightIsNotTrustedWhileThePageGoesAndTheAppSaysNothing() {
        var f = on(clip: page)
        let over = CGPoint(x: 400, y: 500)
        f.stir(at: 1, scroll: over)
        XCTAssertFalse(f.unsure(at: 1.02))
        f.stir(at: 1.08, scroll: over)
        XCTAssertTrue(f.unsure(at: 1.09))
        XCTAssertNil(f.saw(.init(window: window, frame: button.offsetBy(dx: 0, dy: -40), clip: page), at: 1.1))
        f.stir(at: 1.12, scroll: over)
        XCTAssertFalse(f.unsure(at: 1.13))
        XCTAssertFalse(f.unsure(at: 2), "she has stopped")
        // Scrolling something else moves nothing here.
        f.stir(at: 3, scroll: CGPoint(x: 400, y: 100))
        f.stir(at: 3.1, scroll: CGPoint(x: 400, y: 100))
        XCTAssertFalse(f.unsure(at: 3.11))
    }
}
