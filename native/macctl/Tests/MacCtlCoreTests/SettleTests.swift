import XCTest
@testable import MacCtlCore

/// A step is waited for by what the app says, not by the clock.
final class SettleTests: XCTestCase {
    /// How long a step that ended at 10 is waited for, asking again whenever something is heard.
    private func waited(_ signs: [(TimeInterval, Settle.Sign)], patience: TimeInterval = 0.25, limit: TimeInterval = 0.5) -> TimeInterval {
        var settle = Settle(), now = 10.0, signs = signs
        while let next = signs.first, next.0 <= now { settle.heard(next.1, at: next.0); signs.removeFirst() }
        while true {
            let left = settle.left(at: now, since: 10, patience: patience, limit: limit)
            if left <= 0 { return now - 10 }
            if let next = signs.first, next.0 <= now + left { now = next.0; settle.heard(next.1, at: now); signs.removeFirst() } else { now += left }
        }
    }

    func testAnAnswerIsEnough() {
        XCTAssertEqual(waited([(10.001, .said)]), 0.061, accuracy: 0.0001)
        XCTAssertEqual(waited([(9.8, .said)]), 0, accuracy: 0.0001, "it answered while the step was still going")
    }

    func testSilenceIsGivenALittleAndNoMore() {
        XCTAssertEqual(waited([]), 0.25, accuracy: 0.0001)
        XCTAssertEqual(waited([(10.2, .said)]), 0.26, accuracy: 0.0001)
    }

    func testWhatIsBeingBuiltIsWaitedForUntilItIsStill() {
        XCTAssertEqual(waited([(10.01, .built), (10.05, .built), (10.1, .built)]), 0.16, accuracy: 0.0001)
    }

    /// A clock, a progress bar, a list that never ends of loading.
    func testNothingIsWaitedForForever() {
        XCTAssertEqual(waited((0..<100).map { (10 + Double($0) * 0.03, .said) }), 0.06, accuracy: 0.0001)
        XCTAssertEqual(waited((0..<100).map { (10 + Double($0) * 0.03, .built) }), 0.5, accuracy: 0.0001)
    }

    func testAStepWhoseEffectWasSeenOnlyWaitsForWhatItOpened() {
        XCTAssertEqual(waited([(10, .said)], patience: 0), 0, accuracy: 0.0001)
        XCTAssertEqual(waited([(10, .said), (10, .built)], patience: 0), 0.06, accuracy: 0.0001)
    }
}
