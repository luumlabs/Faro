import XCTest
@testable import MacCtlCore

final class DragPathTests: XCTestCase {
    private let from = CGPoint(x: 100, y: 40), to = CGPoint(x: 20, y: 200)

    /// The points it goes through, stopped after so many of them.
    private func path(stoppedAfter: Int?) -> (points: [CGPoint], arrived: Bool) {
        var points: [CGPoint] = []
        let arrived = DragPath.follow(from: from, to: to, steps: 4, stopped: { stoppedAfter.map { points.count >= $0 } == true }) { points.append($0) }
        return (points, arrived)
    }

    func testItGoesWhereItWasSent() {
        let (points, arrived) = path(stoppedAfter: nil)
        XCTAssertTrue(arrived)
        XCTAssertEqual(points.count, 4)
        XCTAssertEqual(points.first, CGPoint(x: 80, y: 80))
        XCTAssertEqual(points.last, to)
    }

    func testStoppedItIsLetGoWhereItBegan() {
        for after in 0...4 {
            let (points, arrived) = path(stoppedAfter: after)
            XCTAssertFalse(arrived)
            XCTAssertEqual(points.last, from, "stopped after \(after)")
            XCTAssertEqual(points.contains(to), after == 4)
        }
        XCTAssertEqual(path(stoppedAfter: 3).points.map(\.y), [80, 120, 160, 120, 80, 40], "back over its own steps, not in one jump")
    }
}
