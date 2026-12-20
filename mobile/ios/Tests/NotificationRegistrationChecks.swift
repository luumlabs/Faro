import Foundation

// Only used by test-faro-notices.sh. The app's real Keychain implementation is not linked.
enum FaroNoticeKeychain {
    static var stored = [String: Data]()
    static var failKey = false
    static func read(_ account: String) -> Data? { stored[account] }
    static func delete(_ account: String) { stored.removeValue(forKey: account) }
    static func write(_ bytes: Data, _ account: String) -> Bool {
        if account == FaroNoticeConfig.keyAccount && failKey { return false }
        stored[account] = bytes
        return true
    }
}

@main struct NotificationRegistrationChecks {
    static func main() throws {
        let key = Data(repeating: 1, count: 32)
        func config(_ id: String) -> FaroNoticeConfig {
            FaroNoticeConfig(mode: "direct", host: "example.invalid", port: 80, fetchToken: id)
        }
        precondition(config("first").save(key: key))
        let old = FaroNoticeConfig.load()!
        precondition(old.isCurrent)
        let encoded = try JSONSerialization.jsonObject(with: FaroNoticeKeychain.stored["config"]!) as! [String: Any]
        precondition(encoded["revision"] == nil)

        let replacement = Data(repeating: 2, count: 32)
        precondition(config("second").save(key: replacement))
        precondition(!old.isCurrent)
        precondition(!FaroNoticeConfig.clear(ifCurrent: old), "A stale 401 erased the current token")
        precondition(!old.save(key: key))
        precondition(FaroNoticeKeychain.stored["key"] == replacement)
        let current = FaroNoticeConfig.load()!
        precondition(current.fetchToken == "second" && current.isCurrent)
        precondition(FaroNoticeConfig.clear(ifCurrent: current))
        precondition(!current.isCurrent && FaroNoticeKeychain.stored.isEmpty)

        precondition(config("third").save(key: key))
        let pending = FaroNoticeConfig.load()!
        FaroNoticeConfig.clear()
        precondition(!pending.isCurrent, "An old refresh can still publish after unpairing")
        precondition(FaroNoticeConfig.load() == nil)

        precondition(config("fourth").save(key: key))
        FaroNoticeKeychain.failKey = true
        precondition(!config("partial").save(key: replacement))
        precondition(FaroNoticeKeychain.stored.isEmpty, "A partial registration mixed credentials")
        print("Verified stale 401 handling, credential rotation, unpairing and interrupted writes.")
    }
}
