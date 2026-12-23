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

    func testPointAndBothDragEndpointsStayOnTheVerifiedWindow() {
        let bounds = CGRect(x: -1500, y: -40, width: 480, height: 310)
        let origin = bounds.origin
        let inside = CGPoint(x: -1020.5, y: 269.5)
        XCTAssertTrue(VisibleWindow.accepts(points: [origin, inside], in: bounds, id: 7, pictured: 7))
        XCTAssertTrue(VisibleWindow.accepts(points: [inside], in: bounds, id: 7, pictured: nil))
        XCTAssertFalse(VisibleWindow.accepts(points: [inside], in: bounds, id: 7, pictured: 8))
        for outside in [CGPoint(x: -1020, y: 20), CGPoint(x: -1200, y: 270), CGPoint(x: -1501, y: 50),
                        CGPoint(x: -1200, y: -41), CGPoint(x: CGFloat.nan, y: 0)] {
            XCTAssertFalse(VisibleWindow.accepts(points: [inside, outside], in: bounds, id: 7, pictured: 7))
            XCTAssertFalse(VisibleWindow.accepts(points: [outside, inside], in: bounds, id: 7, pictured: 7))
        }
    }

    func testAppKitTitleButtonsInFrontOfTheSingleFocusedSurface() {
        let frame = CGRect(x: 220, y: 1028, width: 420, height: 192)
        let controls = CGRect(x: 226, y: 1034, width: 66, height: 20)
        func match(_ list: [CGRect], title: String? = nil, buttons: [CGRect] = []) -> CGRect? {
            VisibleWindow.match(list, frame: frame, bounds: { $0 }, title: { _ in title }, buttons: { buttons })
        }
        XCTAssertEqual(match([controls, frame]), frame)
        XCTAssertEqual(match([controls, frame], title: ""), frame)
        XCTAssertEqual(match([controls, frame], title: "Window"), frame)
        XCTAssertEqual(match([controls, frame], title: "Ventana"), frame)
        XCTAssertNil(match([controls, frame], title: "Window 2"))
        XCTAssertNil(match([controls, frame], title: "Other"))
        XCTAssertNil(match([controls, frame, frame]))
        XCTAssertNil(match([controls, controls, frame]))
        XCTAssertNil(match([controls.offsetBy(dx: 80, dy: 0), frame]))
        XCTAssertNil(match([controls.offsetBy(dx: 0, dy: 25), frame]))
        XCTAssertNil(match([controls.insetBy(dx: -2, dy: -2), frame]))
        let buttons = [232, 254, 276].map { CGRect(x: $0, y: 1037, width: 14, height: 14) }
        XCTAssertEqual(match([controls.insetBy(dx: -2, dy: -2), frame], buttons: buttons), frame)
        XCTAssertNil(match([controls, frame], buttons: [buttons[0].offsetBy(dx: 0, dy: 72)]))
        XCTAssertNil(match([controls, frame], buttons: buttons.map { $0.offsetBy(dx: 0, dy: 72) }))
    }

    func testBrowserRequiresTitleControlsEvenWithTheExactAppKitFootprint() {
        let frame = CGRect(x: 220, y: 1028, width: 420, height: 192)
        let controls = CGRect(x: 226, y: 1034, width: 66, height: 20)
        let buttons = [232, 254, 276].map { CGRect(x: $0, y: 1037, width: 14, height: 14) }
        func allowed(_ frames: [CGRect], title: String? = "Window") -> Bool {
            VisibleWindow.titleAccessory(controls, title: title, owner: frame, buttons: frames, requireButtons: true)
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
        func match(_ controls: [CGRect], _ surfaces: [CGRect]) -> CGRect? {
            VisibleWindow.match(surfaces, frame: owner, bounds: { $0 }, title: { _ in "Window" }, buttons: { controls })
        }
        XCTAssertEqual(match(buttons, [chrome, owner]), owner)
        XCTAssertNil(match([], [chrome, owner]))
        XCTAssertNil(match([buttons[0]], [chrome, owner]))
        XCTAssertNil(match(buttons, [chrome, owner, owner]))
        XCTAssertNil(match(buttons, [chrome.offsetBy(dx: 12, dy: 0), owner]))
    }

    func testDelayedCaptureNeedsSameOwnerFrameAndWindow() {
        let frame = CGRect(x: -800, y: 100, width: 500, height: 400)
        func unchanged(_ pid: Int32?, _ id: UInt32?, _ live: CGRect?) -> Bool {
            VisibleWindow.unchanged(pid: 42, id: 2, frame: frame, owner: pid, window: id, bounds: live)
        }
        XCTAssertTrue(unchanged(42, 2, frame))
        XCTAssertFalse(unchanged(42, 9, frame))
        XCTAssertFalse(unchanged(50, 2, frame))
        XCTAssertFalse(unchanged(42, 2, frame.offsetBy(dx: 1, dy: 0)))
        XCTAssertFalse(unchanged(nil, 2, frame))
        XCTAssertFalse(unchanged(42, nil, nil))
    }
}
