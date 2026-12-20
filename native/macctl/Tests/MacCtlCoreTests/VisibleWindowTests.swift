import XCTest
import MacCtlCore

final class VisibleWindowTests: XCTestCase {
    func testOnlyAnUnambiguousFrontMatchCanBePictured() {
        let frame = CGRect(x: -800, y: 80, width: 400, height: 320)
        let near = frame.offsetBy(dx: 0.5, dy: -1)
        let larger = frame.insetBy(dx: -90, dy: -90)
        let taller = CGRect(x: -800, y: 80, width: 400, height: 370)
        XCTAssertEqual(VisibleWindow.match([near, larger], frame: frame, bounds: { $0 }), near)
        for candidates in [[], [taller], [larger, frame], [frame, near], [frame.offsetBy(dx: 2, dy: 0)]] {
            XCTAssertNil(VisibleWindow.match(candidates, frame: frame, bounds: { $0 }))
        }
    }
}
