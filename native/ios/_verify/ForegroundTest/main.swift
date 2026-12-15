import Dispatch
import Foundation

// Two foreground cycles overlap when the first wake is suspended as iOS backgrounds the app again.
let gate = ForegroundGate(initialForeground: false)
gate.noteBeat(suspended: true, wall: CFAbsoluteTimeGetCurrent())
let first = gate.prepareForeground(wallGapLimit: 60)
precondition(first.changed && first.suspended)
let duplicate = gate.prepareForeground(wallGapLimit: 60)
precondition(!duplicate.changed && duplicate.cycle == first.cycle)
gate.enterBackground()
gate.notePath(online: false, changedWhileAway: true)
gate.notePath(online: true, changedWhileAway: true)
let second = gate.prepareForeground(wallGapLimit: 60)
precondition(second.suspended && second.online && second.cycle != first.cycle)
precondition(gate.activeCycle == second.cycle)

let entered = DispatchSemaphore(value: 0)
let dial = DispatchSemaphore(value: 0)
Task.detached {
    entered.signal()
    await gate.waitIfWakePending()
    dial.signal()
}
precondition(entered.wait(timeout: .now() + 2) == .success)
precondition(!gate.finishWake(for: first.cycle))
precondition(dial.wait(timeout: .now() + .milliseconds(75)) == .timedOut,
             "A previous wake let a dial through before the active cycle finished")
precondition(gate.finishWake(for: second.cycle))
precondition(dial.wait(timeout: .now() + 2) == .success)

// Node teardown releases waiting background and foreground requests even without a lifecycle callback.
gate.enterBackground()
gate.noteBeat(suspended: true, wall: CFAbsoluteTimeGetCurrent())
_ = gate.prepareForeground(wallGapLimit: 60)
precondition(gate.finishWake(for: nil))
Task.detached {
    await gate.waitIfWakePending()
    dial.signal()
}
precondition(dial.wait(timeout: .now() + 2) == .success)

gate.enterBackground(wall: CFAbsoluteTimeGetCurrent() - 299)
let almostLong = gate.prepareForeground(wallGapLimit: 60)
precondition(almostLong.changed && almostLong.suspended && gate.activeLongCycle == nil)
gate.enterBackground(wall: CFAbsoluteTimeGetCurrent() - 301)
let long = gate.prepareForeground(wallGapLimit: 60)
precondition(long.changed && gate.activeLongCycle == long.cycle)
gate.enterBackground()
precondition(gate.activeLongCycle == nil)

// What the forwarders ask (the hold): from the instant a suspended app comes to the front until its wake is finished,
// and while a wake after a change of path is under way, nothing from before may go out through the tunnel.
let hold = ForegroundGate(initialForeground: true)
precondition(!hold.holdsTunnel, "Nothing is held while the app is simply in front")
hold.enterBackground(wall: CFAbsoluteTimeGetCurrent() - 120)
precondition(!hold.holdsTunnel, "Going to the background holds nothing")
let back = hold.prepareForeground(wallGapLimit: 60)
precondition(back.suspended && hold.holdsTunnel, "The hold begins in the same call that tells the page it is in front")
precondition(!hold.finishWake(for: back.cycle &+ 1) && hold.holdsTunnel, "Another cycle's wake cannot end it")
precondition(hold.finishWake(for: back.cycle) && !hold.holdsTunnel, "Its own wake ends it")

// A return that was not a suspension holds nothing: its connections were never cut.
hold.enterBackground()
let brief = hold.prepareForeground(wallGapLimit: 60)
precondition(brief.changed && !brief.suspended && !hold.holdsTunnel)

// Back with no network there is no wake to wait for.
hold.enterBackground(wall: CFAbsoluteTimeGetCurrent() - 120)
hold.notePath(online: false, changedWhileAway: true)
let offline = hold.prepareForeground(wallGapLimit: 60)
precondition(offline.suspended && !offline.online && !hold.holdsTunnel)
// …but the tunnel ends of what the reset closes wait for a path: said now, they would reach nobody.
precondition(hold.holdsEnds)

// A stopped node lets go of everything a wake held.
hold.notePath(online: true, changedWhileAway: false)
hold.enterBackground(wall: CFAbsoluteTimeGetCurrent() - 120)
_ = hold.prepareForeground(wallGapLimit: 60)
precondition(hold.holdsTunnel && hold.finishWake(for: nil) && !hold.holdsTunnel)

// A change of path while in front holds while its wake is under way; two that overlap end with the last one.
hold.notePathWake(true)
precondition(hold.holdsTunnel)
hold.notePathWake(true)
hold.notePathWake(false)
precondition(hold.holdsTunnel, "The first of two overlapping wakes ended: the second still holds")
hold.notePathWake(false)
precondition(!hold.holdsTunnel)
hold.notePathWake(false)
hold.notePathWake(true)
precondition(hold.holdsTunnel, "An end that had no beginning is not owed a hold")
hold.notePathWake(false)
precondition(!hold.holdsTunnel)

// The tunnel end of a closed connection waits for the same as everything else, and for a path. When the path is
// back its wake begins in the same step: there is no instant in which an end kept for either is let go.
let ends = ForegroundGate(initialForeground: true)
precondition(!ends.holdsEnds && !ends.holdsTunnel)
ends.notePath(online: false, changedWhileAway: false)
precondition(ends.holdsEnds && !ends.holdsTunnel, "With no path only the ends wait: a dial goes at once")
ends.notePath(online: true, changedWhileAway: false, wakes: true)
precondition(ends.holdsEnds && ends.holdsTunnel, "The path is back and its wake is under way")
ends.notePathWake(false)
precondition(!ends.holdsEnds && !ends.holdsTunnel, "The wake is done: nothing waits")
ends.notePath(online: true, changedWhileAway: false)
precondition(!ends.holdsTunnel, "A word about the path that begins no wake holds nothing")
print("PASS foreground gate: duplicate events, overlapping wakes, network changes, stopped node, the five-minute threshold, the hold the forwarders ask about, and the tunnel ends that wait for a path")
