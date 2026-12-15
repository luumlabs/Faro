import Foundation
import os
#if canImport(UIKit)
import UIKit
#endif

/// Synchronizes foreground wake transitions between the main thread (UIKit scene
/// notifications) and the TailnetController actor so JS hears `foreground` in 0 ms
/// and no `connect()` call can slip past before `FaroTsnetWoke` starts.
final class ForegroundGate: Sendable {
    struct State {
        var inForeground: Bool
        var cycle: UInt64 = 0
        var longCycle: UInt64?
        var backgroundAt: CFAbsoluteTime?
        var lastWallBeat = CFAbsoluteTimeGetCurrent()
        var sawSuspension = false
        var pathOnline = true
        var pathChangedWhileAway = false
        var wakePending = false
        var wakeWaiters: [CheckedContinuation<Void, Never>] = []
        /// Wakes after a change of path that are under way (TailnetController.pathUpdated).
        var pathWakes = 0
    }

    private let lock: OSAllocatedUnfairLock<State>

    init(initialForeground: Bool = ForegroundGate.currentForeground()) {
        self.lock = OSAllocatedUnfairLock(initialState: State(inForeground: initialForeground))
    }

    static func currentForeground() -> Bool {
        #if canImport(UIKit)
        if Thread.isMainThread {
            return MainActor.assumeIsolated { UIApplication.shared.applicationState != .background }
        }
        return DispatchQueue.main.sync {
            MainActor.assumeIsolated { UIApplication.shared.applicationState != .background }
        }
        #else
        return true
        #endif
    }

    var activeCycle: UInt64? {
        lock.withLock { $0.inForeground ? $0.cycle : nil }
    }

    var activeLongCycle: UInt64? {
        lock.withLock { $0.inForeground ? $0.longCycle : nil }
    }

    func noteBeat(suspended: Bool, wall: CFAbsoluteTime) {
        lock.withLock { s in
            if suspended { s.sawSuspension = true }
            s.lastWallBeat = wall
        }
    }

    func noteReset(wall: CFAbsoluteTime) {
        lock.withLock { s in
            s.lastWallBeat = wall
            s.sawSuspension = false
            s.pathChangedWhileAway = false
        }
    }

    /// `wakes`: a wake after this change of path begins with it (ended with `notePathWake(false)`), in one step:
    /// between a path that is back and its wake nothing that was waiting for either is let go.
    func notePath(online: Bool, changedWhileAway: Bool, wakes: Bool = false) {
        lock.withLock { s in
            s.pathOnline = online
            if changedWhileAway { s.pathChangedWhileAway = true }
            if wakes { s.pathWakes += 1 }
        }
    }

    func enterBackground(wall: CFAbsoluteTime = CFAbsoluteTimeGetCurrent()) {
        lock.withLock { s in
            if s.backgroundAt == nil { s.backgroundAt = wall }
            s.inForeground = false
        }
    }

    /// Called synchronously on the main thread when the scene enters foreground.
    /// Closes `wakePending` immediately when suspended so any concurrent `connect()`
    /// waits for `FaroTsnetWoke` even before the actor task runs.
    func prepareForeground(wallGapLimit: CFAbsoluteTime) -> (changed: Bool, suspended: Bool, online: Bool, awayMs: Int, cycle: UInt64) {
        lock.withLock { s in
            guard !s.inForeground else { return (false, false, s.pathOnline, 0, s.cycle) }
            s.inForeground = true
            s.cycle &+= 1
            let now = CFAbsoluteTimeGetCurrent()
            let away = max(0, now - (s.backgroundAt ?? now))
            s.longCycle = away >= 300 ? s.cycle : nil
            s.backgroundAt = nil
            let gap = now - s.lastWallBeat >= wallGapLimit
            s.lastWallBeat = now
            let suspended = away >= 30 || s.sawSuspension || gap || s.pathChangedWhileAway
            s.sawSuspension = false
            s.pathChangedWhileAway = false
            if suspended && s.pathOnline {
                s.wakePending = true
            }
            return (true, suspended, s.pathOnline, Int(away * 1000), s.cycle)
        }
    }

    /// A stopped node releases all waiters. A lifecycle callback can only finish its own wake.
    @discardableResult
    func finishWake(for cycle: UInt64?) -> Bool {
        let waiters = lock.withLock { s -> [CheckedContinuation<Void, Never>]? in
            if let cycle, cycle != s.cycle { return nil }
            s.wakePending = false
            let ws = s.wakeWaiters
            s.wakeWaiters.removeAll()
            return ws
        }
        guard let waiters else { return false }
        for w in waiters { w.resume() }
        return true
    }

    /// The node is being told it woke (after a suspension, from the instant the scene comes to the front; or after
    /// a change of path) and has not finished looking for its paths. Until it has, nothing of the connections from
    /// before may go out through the tunnel: the forwarders ask (LoopbackForwarder's `hold`).
    var holdsTunnel: Bool {
        lock.withLock { $0.wakePending || $0.pathWakes > 0 }
    }

    /// The tunnel end of a connection that was closed waits for the same, and for a path: closed with none, its
    /// FIN reaches nobody and can still be the handshake that is lost (LoopbackForwarder's `holdEnds`).
    var holdsEnds: Bool {
        lock.withLock { $0.wakePending || $0.pathWakes > 0 || !$0.pathOnline }
    }

    /// A wake after a change of path begins (`true`) or is over.
    func notePathWake(_ under: Bool) {
        lock.withLock { s in s.pathWakes = max(0, s.pathWakes + (under ? 1 : -1)) }
    }

    func waitIfWakePending() async {
        let fast = lock.withLock { !$0.wakePending }
        if fast { return }
        await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
            let resumeNow = lock.withLock { s -> Bool in
                if !s.wakePending { return true }
                s.wakeWaiters.append(cont)
                return false
            }
            if resumeNow { cont.resume() }
        }
    }
}
