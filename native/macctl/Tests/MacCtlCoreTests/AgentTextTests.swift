import XCTest
@testable import MacCtlCore

final class AgentTextTests: XCTestCase {
    func testEveryLineBreakEndsALine() {
        XCTAssertEqual(AgentText.lines("a\nb\r\nc\rd\u{2028}e\u{2029}f\u{85}g"), ["a", "b", "c", "d", "e", "f", "g"])
        XCTAssertEqual(AgentText.lines("una sola"), ["una sola"])
        XCTAssertEqual(AgentText.lines(""), [""])
        XCTAssertEqual(AgentText.lines("fin\n"), ["fin", ""])
        // A line never carries a Return key: the caller types the break.
        for line in AgentText.lines("x\u{2028}y\u{2029}z\u{85}w\r\nv") {
            XCTAssertFalse(TypeChunker.segments(line).contains(.key(TypeChunker.returnKey)), line.debugDescription)
        }
    }

    func testATabStaysTheTabKey() {
        // «Ana\t30\tMadrid» fills three cells or fields, as typed anywhere else.
        XCTAssertEqual(AgentText.lines("Ana\t30\tMadrid"), ["Ana\t30\tMadrid"])
        XCTAssertEqual(TypeChunker.segments(AgentText.lines("Ana\t30")[0]).filter { $0 == .key(TypeChunker.tabKey) }.count, 1)
    }

    func testWhatIsSaidOfAFieldAfterTypingInIt() {
        func note(still: Bool = false, beside: Bool = false, readable: Bool = true, background: Bool = true) -> String? {
            AgentText.typingNote(still: still, beside: beside, readable: readable, background: background)
        }
        XCTAssertNil(note())
        XCTAssertEqual(note(still: true), "the original field did not change; verify where the keys landed before retrying with foreground: true")
        XCTAssertEqual(note(still: true, background: false), "the original field did not change; verify where the keys landed before typing again")
        XCTAssertEqual(note(beside: true)?.contains("kept the text it had"), true)
        XCTAssertEqual(note(readable: false)?.contains("could not be verified"), true)
    }

    func testATextThatWasToReplaceAnotherAndWentInNextToIt() {
        XCTAssertTrue(AgentText.beside("adiós", "hola", gives: "holaadiós"))
        XCTAssertTrue(AgentText.beside("adiós", "hola", gives: "adióshola"))
        XCTAssertTrue(AgentText.beside("adiós", "hola", gives: "hoadiósla"), "at the caret, in the middle")
        XCTAssertFalse(AgentText.beside("adiós", "hola", gives: "adiós"))
        // A field that writes it its own way is not one that kept what it had.
        XCTAssertFalse(AgentText.beside("25", "0", gives: "25,00"))
        XCTAssertFalse(AgentText.beside("adiós", "", gives: "adiós"))
        XCTAssertFalse(AgentText.beside("adiós", nil, gives: "holaadiós"))
    }

    func testThePaceOfALongTextGetsThereBeforeTheCallEnds() {
        XCTAssertEqual(AgentText.pace("Hola"), 30)
        XCTAssertEqual(AgentText.pace(String(repeating: "a", count: 5_000)), 12)
        for count in [401, 10_000, 25_000, 60_000] {
            XCTAssertLessThanOrEqual(AgentText.pace(String(repeating: "a", count: count)) * count, 120_000)
        }
    }
}
