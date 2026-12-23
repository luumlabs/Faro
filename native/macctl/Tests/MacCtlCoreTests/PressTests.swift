import XCTest
@testable import MacCtlCore

/// How a click on an element or on a point is made without her pointer (Act.click).
final class PressTests: XCTestCase {
    private func click(_ role: String, _ actions: [String], button: String = "left", count: Int = 1, selectable: Bool = false) -> Press? {
        Press.of(button: button, count: count, role: role, actions: actions, selectable: { selectable })
    }

    func testAClickOnATextFieldPutsTheCaretInItAndNeverPressesItsReturn() {
        for role in Press.textRoles { XCTAssertEqual(click(role, ["AXConfirm", "AXShowMenu"]), .focus) }
        XCTAssertNil(click("AXGroup", ["AXConfirm"]))
        // A page's field that offers a press of its own hears the click.
        XCTAssertEqual(click("AXTextField", ["AXPress", "AXConfirm"]), .perform("AXPress"))
    }

    func testOneClickSelectsAndTwoOpen() {
        XCTAssertEqual(click("AXRow", ["AXOpen", "AXShowMenu"], selectable: true), .select)
        XCTAssertEqual(click("AXRow", ["AXOpen"], count: 2, selectable: true), .perform("AXOpen"))
        XCTAssertNil(click("AXRow", ["AXShowMenu"], count: 2, selectable: true))
        XCTAssertNil(click("AXButton", ["AXPress"], count: 2), "a press is one click, not two")
    }

    func testTheOtherButtonOpensTheMenuTheElementOffers() {
        XCTAssertEqual(click("AXRow", ["AXPress", "AXShowMenu"], button: "right"), .perform("AXShowMenu"))
        XCTAssertNil(click("AXRow", ["AXPress"], button: "right"))
        XCTAssertNil(click("AXButton", ["AXPress"], button: "middle"))
    }

    func testWhetherItCanBeSelectedIsAskedOnlyWhenNothingElseWouldDo() {
        XCTAssertEqual(Press.of(button: "left", count: 1, role: "AXButton", actions: ["AXPress"], selectable: { XCTFail("asked"); return true }), .perform("AXPress"))
    }

    func testAPointIsPressedWholeOnlyWhereItDoesNotMatterWhereItFalls() {
        XCTAssertEqual(Press.at(role: "AXButton", actions: ["AXPress"]), .perform("AXPress"))
        XCTAssertEqual(Press.at(role: "AXTextArea", actions: ["AXConfirm"]), .focus)
        for role in ["AXSlider", "AXImage", "AXGroup", "AXWebArea"] { XCTAssertNil(Press.at(role: role, actions: ["AXPress"]), role) }
        XCTAssertNil(Press.at(role: "AXButton", actions: []))
    }
}
