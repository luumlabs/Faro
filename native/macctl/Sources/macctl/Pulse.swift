import ApplicationServices
import Foundation
import MacCtlCore

/// What an app says of itself while steps run on it (accessibility notifications), for them to wait for the app and not
/// for the clock (MacCtlCore/Settle). Kept only while they run: an app pays for every notice somebody listens to.
@MainActor
final class Pulse {
    private static let signs: [String: Settle.Sign] = {
        let built = [kAXWindowCreatedNotification, kAXSheetCreatedNotification, kAXDrawerCreatedNotification, kAXCreatedNotification,
                     kAXUIElementDestroyedNotification, kAXFocusedWindowChangedNotification, kAXMainWindowChangedNotification,
                     kAXLayoutChangedNotification, kAXRowCountChangedNotification, kAXMenuOpenedNotification, kAXMenuClosedNotification,
                     "AXLoadComplete"]
        let said = [kAXFocusedUIElementChangedNotification, kAXValueChangedNotification, kAXTitleChangedNotification,
                    kAXSelectedTextChangedNotification, kAXSelectedRowsChangedNotification, kAXSelectedChildrenChangedNotification]
        return Dictionary(uniqueKeysWithValues: built.map { ($0, .built) } + said.map { ($0, .said) })
    }()

    private var observer: AXObserver?
    private var settle = Settle()
    /// The app has said something since `listen`.
    private(set) var answered = false
    /// One of its menus is open: it takes the keyboard, whatever window is in front.
    private(set) var menuOpen = false

    init(_ c: Engine.Ctx) {
        let made = AXObserverCreate(c.pid, { _, _, name, pulse in
            guard let pulse else { return }
            MainActor.assumeIsolated { Unmanaged<Pulse>.fromOpaque(pulse).takeUnretainedValue().heard(name as String) }
        }, &observer)
        guard made == .success, let observer else { return }
        let me = Unmanaged.passUnretained(self).toOpaque()
        for name in Self.signs.keys where AXObserverAddNotification(observer, c.appEl, name as CFString, me) == .cannotComplete { break }
        CFRunLoopAddSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(observer), .defaultMode)
    }

    func end() {
        if let observer { CFRunLoopRemoveSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(observer), .defaultMode) }
        observer = nil
    }

    private func heard(_ name: String) {
        guard let sign = Self.signs[name] else { return }
        answered = true
        settle.heard(sign, at: Self.now)
        if name == kAXMenuOpenedNotification { menuOpen = true }
        if name == kAXMenuClosedNotification { menuOpen = false }
    }

    private static var now: TimeInterval { ProcessInfo.processInfo.systemUptime }

    /// A step begins: what the app says from here on is its answer.
    func listen() {
        settle = Settle()
        answered = false
    }

    /// Waits until the app has answered and is still, or has been silent for `patience`, `limit` at most.
    func wait(patience: TimeInterval, limit: TimeInterval) {
        let end = Self.now
        while !Flags.shared.abortRequested {
            // What the app has already said, first.
            while CFRunLoopRunInMode(.defaultMode, 0, true) == .handledSource {}
            let left = settle.left(at: Self.now, since: end, patience: patience, limit: limit)
            guard left > 0 else { return }
            // Without anything to listen to, the run loop comes back at once.
            if CFRunLoopRunInMode(.defaultMode, left, true) == .finished { Thread.sleep(forTimeInterval: left) }
        }
    }
}
