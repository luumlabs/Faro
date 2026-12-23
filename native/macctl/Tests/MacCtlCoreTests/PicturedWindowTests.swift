import CoreGraphics
import XCTest
@testable import MacCtlCore

/// x/y read off a window's capture are pressed only while that window is as it was pictured, and in that window.
final class PicturedWindowTests: XCTestCase {
    private let then = CGRect(x: 600, y: 300, width: 800, height: 600)

    func testAWindowAsItWasPicturedIsPressed() {
        XCTAssertNil(PicturedWindow.stale(then: then, now: then))
        // Rounding in the capture (one decimal) is not a move.
        XCTAssertNil(PicturedWindow.stale(then: CGRect(x: 600.1, y: 299.9, width: 800.1, height: 599.9), now: then))
    }

    func testAWindowSheMovedResizedOrClosedIsNot() {
        XCTAssertNotNil(PicturedWindow.stale(then: then, now: CGRect(x: 640, y: 300, width: 800, height: 600)))
        // The same corner, and what was at the point has gone elsewhere with the new size.
        XCTAssertNotNil(PicturedWindow.stale(then: then, now: CGRect(x: 600, y: 300, width: 900, height: 600)))
        XCTAssertNotNil(PicturedWindow.stale(then: then, now: nil))
    }

    /// Two windows of an app, one over the other: the point is of the one behind, which was pictured.
    func testTheElementAtAPointIsTheInnermostOfThatWindow() {
        let frames: [String: CGRect] = [
            "window": then, "toolbar": CGRect(x: 600, y: 300, width: 800, height: 40), "body": CGRect(x: 600, y: 340, width: 800, height: 560),
            "row": CGRect(x: 600, y: 400, width: 800, height: 30), "send": CGRect(x: 1300, y: 402, width: 60, height: 24),
        ]
        let tree = ["window": ["toolbar", "body", "detached"], "body": ["row"], "row": ["send"]]
        func at(_ x: Double, _ y: Double) -> String {
            PicturedWindow.innermost(of: "window", at: CGPoint(x: x, y: y)) { (tree[$0] ?? []).map { ($0, frames[$0]) } }
        }
        XCTAssertEqual(at(1310, 410), "send")
        XCTAssertEqual(at(700, 410), "row")
        XCTAssertEqual(at(700, 310), "toolbar")
        XCTAssertEqual(at(700, 800), "body")
        XCTAssertEqual(at(10, 10), "window")
    }
}
