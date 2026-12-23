import XCTest
@testable import MacCtlCore

/// What opens in the middle of a batch stops the steps it would swallow, and no others.
final class BatchTests: XCTestCase {
    private let window = Batch.Opened(modal: false, writing: nil)
    private let compose = Batch.Opened(modal: false, writing: true)
    private let savePanel = Batch.Opened(modal: true, writing: true)
    private let question = Batch.Opened(modal: true, writing: false)

    func testAControlOfTheWindowIsStillPressedUnlessSomethingHoldsIt() {
        for opened in [window, compose] { XCTAssertTrue(Batch.goesOn(.element(inside: false), after: opened)) }
        for opened in [savePanel, question] {
            XCTAssertFalse(Batch.goesOn(.element(inside: false), after: opened))
            XCTAssertTrue(Batch.goesOn(.element(inside: true), after: opened))
            XCTAssertFalse(Batch.goesOn(.menuBar, after: opened))
        }
    }

    func testTextGoesToTheFieldThatOpenedForIt() {
        XCTAssertTrue(Batch.goesOn(.text, after: compose))
        XCTAssertTrue(Batch.goesOn(.text, after: savePanel))
        XCTAssertFalse(Batch.goesOn(.text, after: question))
        // Suggestions under the field being written: the keyboard never left it.
        XCTAssertTrue(Batch.goesOn(.text, after: window))
    }

    /// Return in a dialog nobody has read presses whatever it offers.
    func testNoKeyIsPressedInWhatNobodyHasRead() {
        for opened in [compose, savePanel, question] { XCTAssertFalse(Batch.goesOn(.key, after: opened)) }
        XCTAssertTrue(Batch.goesOn(.key, after: window))
    }

    func testAPointIsPressedWhereNothingCoversIt() {
        XCTAssertTrue(Batch.goesOn(.point(covered: false), after: window))
        XCTAssertFalse(Batch.goesOn(.point(covered: true), after: window))
        XCTAssertFalse(Batch.goesOn(.point(covered: false), after: question))
    }

    func testAPauseSendsNothing() {
        XCTAssertTrue(Batch.goesOn(.nowhere, after: question))
    }

    func testWhatAStepSendsToWhateverHoldsTheKeyboard() {
        func next(_ action: String, text: String? = nil, key: String? = nil) -> Batch.Next { .of(action: action, text: text, key: key) }
        XCTAssertEqual(next("type", text: "Carta a Marta"), .text)
        XCTAssertEqual(next("key", key: "a"), .text)
        XCTAssertEqual(next("key", key: "return"), .key)
        XCTAssertEqual(next("key", key: "cmd+w"), .key)
        // A line break is a Return: it presses the button a dialog offers first.
        XCTAssertEqual(next("type", text: "Carta\n"), .key)
        XCTAssertEqual(next("scroll"), .key)
        XCTAssertEqual(next("menu"), .menuBar)
        XCTAssertEqual(next("wait"), .nowhere)
    }

    func testAStepIsAnsweredWithTheWindowItWorkedIn() {
        let open = ["en primer plano", "detrás"]
        // The app goes on writing in the one in front: it would seem that nothing changed.
        XCTAssertEqual(Batch.shows(worked: "detrás", keyboard: open[0], now: open[0], open: open), "detrás")
        XCTAssertEqual(Batch.shows(worked: "detrás", keyboard: nil, now: nil, open: open), "detrás")
    }

    func testAWindowThatTookTheKeyboardIsWhatTheStepDid() {
        XCTAssertNil(Batch.shows(worked: "detrás", keyboard: "en primer plano", now: "recién abierta", open: ["recién abierta", "en primer plano", "detrás"]))
        XCTAssertNil(Batch.shows(worked: "detrás", keyboard: nil, now: "recién abierta", open: ["recién abierta", "detrás"]))
    }

    func testWithoutAWindowOfItsOwnTheAppsIsRead() {
        XCTAssertNil(Batch.shows(worked: nil, keyboard: "carta", now: "carta", open: ["carta"]), "keys, or a menu")
        XCTAssertNil(Batch.shows(worked: "cerrada", keyboard: "carta", now: "carta", open: ["carta"]))
    }
}
