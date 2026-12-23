import Foundation

/// Text the agent types into a page's field (typeOnPage), line by line. Every kind of line break ends a line, the
/// Unicode separators too (the caller types the break: Shift+Return in a field of several lines, a space in a one-line
/// one; typed as a character, U+2028 and U+2029 would be a bare Return). Anything else stays in its line and is typed
/// as everywhere else: a tab is the Tab key (TypeChunker).
public enum AgentText {
    /// What is said of a field after typing in it: it reads as it did (`still`), it has the old text next to the new one
    /// (`beside`), or it does not say what it has (not `readable`). Nil: nothing to say.
    public static func typingNote(still: Bool, beside: Bool, readable: Bool, background: Bool) -> String? {
        if still {
            return "the original field did not change; verify where the keys landed before " + (background ? "retrying with foreground: true" : "typing again")
        }
        if beside { return "the field kept the text it had, with the new one next to it; read it before going on" }
        return readable ? nil : "typed key by key; the field value could not be verified"
    }

    /// Whether a text that was to take the place of another went in next to it: the page ignored the selection.
    public static func beside(_ text: String, _ before: String?, gives after: String?) -> Bool {
        guard let before, let after, !before.isEmpty, !text.isEmpty, after.count == before.count + text.count else { return false }
        return after.indices.contains { i in
            after[i...].hasPrefix(text) && after[..<i] + after[i...].dropFirst(text.count) == before
        }
    }

    /// Milliseconds between characters typed into a page: a typing pace, faster for a long text and, for one nobody
    /// would type, whatever gets it there in a couple of minutes, still a key at a time.
    public static func pace(_ text: String) -> Int {
        text.count <= 400 ? 30 : max(2, min(12, 120_000 / text.count))
    }

    static let breaks: Set<Character> = ["\n", "\r", "\r\n", "\u{2028}", "\u{2029}", "\u{85}"]

    public static func lines(_ text: String) -> [String] {
        var out: [String] = []
        var current = ""
        for ch in text {
            if breaks.contains(ch) {
                out.append(current)
                current = ""
                continue
            }
            current.append(ch)
        }
        out.append(current)
        return out
    }
}
