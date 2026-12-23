import XCTest
import MacCtlCore

final class VisibleWindowTests: XCTestCase {
    func testTwoWindowsOfAnAppInTheSamePlaceAreToldApartByTheirTitle() {
        let frame = CGRect(x: 0, y: 25, width: 1440, height: 875)
        func own(_ names: [String?], title: String?) -> Int? {
            VisibleWindow.own(Array(names.enumerated()), frame: frame, title: title, bounds: { _ in frame }, name: { $0.element })?.offset
        }
        // The one asked for is behind the other, whichever comes first.
        XCTAssertEqual(own(["Lista de regalos", "Carta a Marta"], title: "Carta a Marta"), 1)
        // A browser says its own name after the page's to accessibility only.
        XCTAssertEqual(own(["Correo", "Mapa"], title: "Mapa - Navegador"), 1)
        XCTAssertNil(own(["Nueva pestaña", "Nueva pestaña"], title: "Nueva pestaña"), "alike: none is guessed")
        XCTAssertNil(own([nil, nil], title: "Carta a Marta"))
        XCTAssertNil(own(["Carta", "Carta a"], title: "Carta a Marta"))
        XCTAssertEqual(own([nil], title: "Carta a Marta"), 0)
        XCTAssertNil(VisibleWindow.own([frame.insetBy(dx: 30, dy: 30)], frame: frame, title: nil, bounds: { $0 }, name: { _ in nil }), "never another for want of it")
    }

    func testWhatAStepOpenedIsWhatWasNotThere() {
        XCTAssertEqual(VisibleWindow.opened(before: [1: true, 2: false], now: [1: true, 2: false]), [])
        XCTAssertEqual(VisibleWindow.opened(before: [1: true], now: [1: true, 5: true]), [5])
        // A menu or a popover the app made before and shows again; a window it keeps out of sight says nothing.
        XCTAssertEqual(VisibleWindow.opened(before: [1: true, 2: false], now: [1: true, 2: true, 9: false]), [2])
        XCTAssertEqual(VisibleWindow.opened(before: [1: true, 5: true], now: [1: true]), [])
        // The app is on another Space.
        XCTAssertEqual(VisibleWindow.opened(before: [1: false], now: [1: false, 5: false]), [5])
    }

    func testBrowserRequiresTitleControlsEvenWithTheExactAppKitFootprint() {
        let frame = CGRect(x: 220, y: 1028, width: 420, height: 192)
        let controls = CGRect(x: 226, y: 1034, width: 66, height: 20)
        let buttons = [232, 254, 276].map { CGRect(x: $0, y: 1037, width: 14, height: 14) }
        func allowed(_ frames: [CGRect], title: String? = "Window") -> Bool {
            VisibleWindow.titleAccessory(controls, title: title, owner: frame, buttons: frames)
        }
        XCTAssertTrue(allowed(buttons))
        XCTAssertFalse(allowed([]))
        XCTAssertFalse(allowed([buttons[0]]))
        XCTAssertFalse(allowed([buttons[0], buttons[0]]))
        XCTAssertFalse(allowed(buttons, title: "Other"))
        XCTAssertFalse(allowed(buttons.map { $0.offsetBy(dx: 45, dy: 0) }))
    }

    func testUnifiedToolbarNeedsMatchingTitleControls() {
        let owner = CGRect(x: -1100, y: 24, width: 1080, height: 710)
        let chrome = CGRect(x: -1084, y: 40, width: 66, height: 20)
        let buttons = [4, 26, 48].map { CGRect(x: chrome.minX + CGFloat($0), y: 43, width: 14, height: 14) }
        func allowed(_ controls: [CGRect], _ box: CGRect) -> Bool {
            VisibleWindow.titleAccessory(box, title: "Window", owner: owner, buttons: controls)
        }
        XCTAssertTrue(allowed(buttons, chrome))
        XCTAssertFalse(allowed([], chrome))
        XCTAssertFalse(allowed([buttons[0]], chrome))
        XCTAssertFalse(allowed(buttons, chrome.offsetBy(dx: 12, dy: 0)))
        XCTAssertFalse(allowed(buttons, chrome.insetBy(dx: -14, dy: -5)))
    }
}
