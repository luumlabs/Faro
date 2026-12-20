import XCTest
import MacCtlCore

final class CursorGlideTests: XCTestCase {
    func testExactLandingWithoutOvershootOnNegativeDisplay() throws {
        let start = CGPoint(x: -720.75, y: -20)
        let end = CGPoint(x: -103, y: -180.5)
        let glide = try XCTUnwrap(CursorGlide(from: start, to: end, reduceMotion: false))
        XCTAssertEqual(glide.position(after: -1), start)
        var last = start
        for frame in 1...24 {
            let now = glide.position(after: glide.duration * Double(frame) / 24)
            XCTAssertGreaterThanOrEqual(now.x, last.x)
            XCTAssertLessThanOrEqual(now.y, last.y)
            last = now
        }
        XCTAssertEqual(glide.position(after: glide.duration), end)
        XCTAssertEqual(glide.position(after: glide.duration + 1), end)
    }

    func testRetargetingFinishesQuicklyAndReusesCurrentPosition() throws {
        let first = try XCTUnwrap(CursorGlide(from: .zero, to: CGPoint(x: 200, y: 100), reduceMotion: false))
        let halfway = first.position(after: first.duration / 2)
        XCTAssertEqual(halfway, CGPoint(x: 100, y: 50))
        let next = try XCTUnwrap(CursorGlide(from: halfway, to: CGPoint(x: 8000, y: -200), reduceMotion: false))
        XCTAssertEqual(next.position(after: 0), halfway)
        XCTAssertLessThan(first.duration, next.duration)
        XCTAssertLessThanOrEqual(next.duration, 0.22)
    }

    func testNoAnimationForTinyMovesOrReducedMotion() {
        XCTAssertNil(CursorGlide(from: .zero, to: CGPoint(x: 0, y: 1), reduceMotion: false))
        XCTAssertNil(CursorGlide(from: .zero, to: CGPoint(x: 500, y: 100), reduceMotion: true))
    }
}
