import Foundation
import TailscaleKit
import os

@_silgen_name("FaroTestHoldRefresh")
private func holdRefresh(_ held: Int32)
@_silgen_name("FaroTestRefreshCount")
private func refreshCount() -> Int32
@_silgen_name("FaroTestSetEngineClosed")
private func setEngineClosed(_ closed: Int32)
@_silgen_name("FaroTestPeerPort")
private func peerPort(_ port: Int32)
@_silgen_name("FaroTestHoldWoke")
private func holdWoke(_ held: Int32)
@_silgen_name("FaroTestWokeCount")
private func wokeCount() -> Int32
@_silgen_name("FaroTestWokeKind")
private func wokeKind() -> Int32

@main struct NodeTest {
    static func main() async throws {
        DispatchQueue.global().asyncAfter(deadline: .now() + 25) { fatalError("A node waiter was left suspended") }
        let tempHome = URL(fileURLWithPath: CommandLine.arguments[1]).resolvingSymlinksInPath()
        try checkJournal(in: tempHome)
        let dir = try TailnetController.stateDirectory().resolvingSymlinksInPath()
        precondition(dir.path.hasPrefix(tempHome.path + "/"), "The test needs an isolated state directory")
        try checkName(in: dir)
        let stage = NodeBarrier.shared
        let first = StartOptions(hostname: "first", verbose: false)
        let second = StartOptions(hostname: "second", verbose: false)
        let controller = TailnetController(foregroundGate: ForegroundGate(initialForeground: true), emit: { _ in })

        let slow = TailnetController(startTimeout: .milliseconds(600), foregroundGate: ForegroundGate(initialForeground: true), emit: { _ in })
        await stage.hold("up-first")
        let earliest = Task { try await slow.start(first) }
        await stage.waitForArrival("up-first")
        try await Task.sleep(for: .milliseconds(250))
        let later = Task { try await slow.start(first) }
        do {
            _ = try await earliest.value
            fatalError("An unresponsive start did not expire")
        } catch FaroTailscaleError.timeout {}
        await stage.release("up-first")
        let recovered = try await later.value
        precondition(recovered.state == .running, "One timeout cancelled a newer start")
        await slow.stop()

        _ = try await controller.start(first)
        await stage.hold("close-first")
        let closing = Task { await controller.stop() }
        await stage.waitForArrival("close-first")
        let restarting = Task { try await controller.start(second) }
        try await Task.sleep(for: .milliseconds(100))
        let duringClose = await controller.current
        precondition(duringClose == .stopped, "Two nodes opened the same state directory")
        await stage.release("close-first")
        await closing.value
        let restarted = try await restarting.value
        precondition(restarted.state == .running && restarted.hostname == second.hostname)
        await controller.stop()

        await stage.hold("handle-first")
        let stale = Task { try await controller.start(first) }
        await stage.waitForArrival("handle-first")
        await controller.stop()
        let replacement = try await controller.start(second)
        await stage.release("handle-first")
        do {
            _ = try await stale.value
            fatalError("An obsolete node took ownership of the replacement")
        } catch FaroTailscaleError.stopped {}
        let final = await controller.current
        precondition(final == replacement && final.state == .running && final.hostname == second.hostname)
        await controller.stop()
        let beforeRemoval = try await controller.start(first)
        precondition(beforeRemoval.state == .running)
        let revokedListener = try await controller.connect(host: "192.0.2.1", port: 80)
        await stage.hold("close-first")
        let logout = Task { await controller.logout() }
        await stage.waitForArrival("close-first")
        do {
            _ = try await controller.start(second)
            fatalError("Reconnect reopened a revoked identity during logout")
        } catch FaroTailscaleError.stopped {}
        do {
            _ = try await controller.connect(host: "192.0.2.1", port: 80, replacePort: revokedListener.port)
            fatalError("A short-wake rotation returned an endpoint during logout")
        } catch FaroTailscaleError.stopped {}
        await stage.release("close-first")
        await logout.value
        precondition(!FileManager.default.fileExists(atPath: dir.path), "The revoked node key directory survived")
        let pairedAgain = try await controller.start(second)
        precondition(pairedAgain.state == .running && FileManager.default.fileExists(atPath: dir.path))
        let marker = dir.appendingPathComponent("synthetic-pairing-sentinel")
        try Data("synthetic".utf8).write(to: marker)
        holdRefresh(1)
        let waking = Task { try await controller.connect(host: "192.0.2.1", port: 80, checkTunnel: true) }
        while refreshCount() == 0 { try await Task.sleep(for: .milliseconds(5)) }
        let concurrentProbe = Task { try await controller.connect(host: "192.0.2.1", port: 80, checkTunnel: true) }
        let concurrentRead = Task { try await controller.connect(host: "192.0.2.1", port: 80) }
        await Task.yield()
        holdRefresh(0)
        let endpoint = try await waking.value
        let otherProbe = try await concurrentProbe.value
        let otherRead = try await concurrentRead.value
        precondition(otherProbe == endpoint && otherRead == endpoint, "Every caller needs the live port after recovery")
        precondition(endpoint.port != 0 && FileManager.default.fileExists(atPath: marker.path),
                     "Refreshing a silent node must retain its pairing directory")
        // The SDK fixture always fails the remote TCP dial. A second check in this cycle still returns
        // the working listener without touching the control session again.
        holdRefresh(1)
        let repeated = try await controller.connect(host: "192.0.2.1", port: 80, checkTunnel: true)
        precondition(repeated.port == endpoint.port && refreshCount() == 1)
        let rotated = try await controller.connect(host: "192.0.2.1", port: 80, replacePort: repeated.port)
        let confirmed = try await controller.connect(host: "192.0.2.1", port: 80, replacePort: repeated.port)
        precondition(rotated == confirmed && rotated.port != repeated.port && refreshCount() == 1,
                     "A short wake changes one local listener without refreshing the node")
        holdRefresh(0)
        // Termination is conclusive even if the control service still reports Running.
        // Hold the close to put both a regular lookup and another check behind it.
        controller.noteDidEnterBackground()
        await controller.applicationDidEnterBackground()
        await comeBack(controller)
        setEngineClosed(1)
        await stage.hold("close-second")
        let renewing = Task { try await controller.connect(host: "192.0.2.1", port: 80, checkTunnel: true) }
        await stage.waitForArrival("close-second")
        let waitingRead = Task { try await controller.connect(host: "192.0.2.1", port: 80) }
        let waitingCheck = Task { try await controller.connect(host: "192.0.2.1", port: 80, checkTunnel: true) }
        await Task.yield()
        setEngineClosed(0)
        await stage.release("close-second")
        let fresh = try await renewing.value
        let readEndpoint = try await waitingRead.value
        let checkedEndpoint = try await waitingCheck.value
        precondition(fresh == readEndpoint && fresh == checkedEndpoint && fresh.secret != rotated.secret)
        precondition(refreshCount() == 1 && FileManager.default.fileExists(atPath: marker.path),
                     "A terminal local engine needs one reopen with the saved identity and no control refresh")
        await controller.stop()
        print("PASS node lifecycle: serialized close/restart, interrupted handle acquisition, logout and fresh pairing")
        try await exerciseSignIn(first: first)
        try await exerciseLongWake(first: first, second: second)
        try await exerciseWakeHold(first: first)
    }

    /// The page the person completes goes away a moment before the node runs: asking for another login then would leave
    /// this one unsaved. One is asked for when the node comes to need it later and nobody offers a page.
    private static func exerciseSignIn(first: StartOptions) async throws {
        let stage = NodeBarrier.shared
        let patience = Duration.milliseconds(40)
        let gate = ForegroundGate(initialForeground: true)
        let controller = TailnetController(signInPatience: patience, foregroundGate: gate, emit: { _ in })
        /// The status read again, twice, once the node has needed a login for long enough.
        func readAgain() async throws {
            await wake(controller, gate, away: 1)
            try await Task.sleep(for: patience * 2)
            await wake(controller, gate, away: 1)
        }
        await stage.hold("up-first")
        await stage.report(#"{"BackendState":"NeedsLogin","AuthURL":"https://login.invalid/a/1"}"#)
        let offered = try await controller.start(first)
        precondition(offered.state == .needsLogin && offered.authURL != nil, "The page to sign in did not reach the app")
        await stage.report(#"{"BackendState":"NeedsLogin"}"#)
        try await readAgain()
        let whileEnding = await stage.logins
        precondition(whileEnding == 0, "Another login was asked for while one was ending")
        await stage.report(#"{"BackendState":"Running","TailscaleIPs":["192.0.2.1"]}"#)
        await wake(controller, gate, away: 1)
        let signedIn = await controller.current
        precondition(signedIn.state == .running)
        await stage.report(#"{"BackendState":"NeedsLogin"}"#)
        try await readAgain()
        await wake(controller, gate, away: 1)
        let expired = await stage.logins
        precondition(expired == 1, "An expired key asks for one login, and only one")
        await controller.stop()
        await stage.release("up-first")
        await stage.report(nil)
        print("PASS sign-in: the page just completed is left alone, and an expired key asks for one login")
    }

    /// Back from a suspension with the page's socket from before still open. Until the node has been told it woke
    /// and has answered, nothing of that socket goes out through it and nothing new is dialed through it: WireGuard
    /// would start its handshake behind that packet, lose it, and wait 5 s for the next (LoopbackForwarder: the hold).
    private static func exerciseWakeHold(first: StartOptions) async throws {
        let peer = try WakePeer()
        peerPort(Int32(try await peer.start()))
        defer { holdWoke(0); peerPort(0); peer.stop() }
        let gate = ForegroundGate(initialForeground: true)
        let controller = TailnetController(foregroundGate: gate, emit: { _ in })
        let host = "192.0.2.1"
        let port: UInt16 = 80
        _ = try await controller.start(first)
        let before = try await controller.connect(host: host, port: port)
        let old = openStream(before, path: "transfer")
        precondition(arrives("begin", on: old), "The stream from before did not open")
        try await waitFor { peer.transferring }
        // Longer than the forwarder's busyGrace: after a suspension nothing has moved on it lately.
        try await Task.sleep(for: .milliseconds(2200))

        let told = wokeCount()
        let dialed = peer.connections
        holdWoke(1)
        gate.enterBackground(wall: CFAbsoluteTimeGetCurrent() - 75)
        await controller.applicationDidEnterBackground()
        let wake = Task { await comeBack(controller) }
        try await waitFor { wokeCount() == told + 1 }
        // The beat may have told the node of this sleep a moment ago: the node is the one to say whether it did.
        precondition(wokeKind() == 2, "The return to the front, over the same path, did not say it may be a sleep the node heard of")
        precondition(ended(old), "The socket from before was not closed towards the page at once")
        // A request the page already had on its way to the listener from before, and its lookup of the way.
        let early = openStream(before, path: "alive")
        let found = OSAllocatedUnfairLock(initialState: false)
        let lookup = Task { () -> (port: UInt16, secret: String) in
            let endpoint = try await controller.connect(host: host, port: port)
            found.withLock { $0 = true }
            return endpoint
        }
        try await Task.sleep(for: .milliseconds(400))
        precondition(peer.streamEnds == 0 && peer.lateBytes == 0, "Something of the socket from before went out through the node while it was being woken")
        precondition(peer.connections == dialed, "Something new was dialed through the node while it was being woken")
        precondition(!found.withLock { $0 }, "A lookup returned before the wake was done")

        holdWoke(0)
        await wake.value
        let after = try await lookup.value
        try await waitFor { peer.streamEnds == 1 }
        precondition(peer.lateBytes == 0, "The end of the socket from before carried bytes")
        precondition(arrives("alive", on: early), "The request that waited for the wake was not served after it")
        let fresh = try await read(after, path: "alive")
        precondition(after.port != before.port && fresh == "alive", "The way found after the wake does not work")
        // Any other wake (a path that changed, a recovery) is for the node to look again, whatever it did before.
        await controller.woke(front: true, forceReset: true)
        precondition(wokeCount() == told + 2 && wokeKind() == 1, "A wake that is not the return to the front was not told in full")
        close(old)
        close(early)
        await controller.stop()
        print("PASS wake hold: the socket from before is closed towards the page at once and let go through the node only after the wake, and nothing new is dialed meanwhile; the return says it may be a sleep the node heard of, any other wake does not")
    }

    /// The page's own socket to the forwarder: opened, identified, and left open.
    private static func openStream(_ endpoint: (port: UInt16, secret: String), path: String) -> Int32 {
        let s = socket(AF_INET, SOCK_STREAM, 0)
        var addr = sockaddr_in()
        addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_port = endpoint.port.bigEndian
        addr.sin_addr.s_addr = inet_addr("127.0.0.1")
        let rc = withUnsafePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.connect(s, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) }
        }
        precondition(rc == 0, "The loopback listener did not accept")
        var on: Int32 = 1
        setsockopt(s, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
        var wait = timeval(tv_sec: 2, tv_usec: 0)
        setsockopt(s, SOL_SOCKET, SO_RCVTIMEO, &wait, socklen_t(MemoryLayout<timeval>.size))
        let request = Array("GET /\(path)?_ft=\(endpoint.secret) HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n".utf8)
        precondition(write(s, request, request.count) == request.count, "The request was not written")
        return s
    }

    /// Whether `text` arrives on `s` (2 s at most between reads).
    private static func arrives(_ text: String, on s: Int32) -> Bool {
        var got = ""
        var buf = [UInt8](repeating: 0, count: 4096)
        while !got.contains(text) {
            let n = Darwin.read(s, &buf, buf.count)
            guard n > 0 else { return false }
            got += String(decoding: buf[0..<n], as: UTF8.self)
        }
        return true
    }

    /// Whether the other side closed `s` (a timeout is not a close).
    private static func ended(_ s: Int32) -> Bool {
        var buf = [UInt8](repeating: 0, count: 4096)
        while true {
            let n = Darwin.read(s, &buf, buf.count)
            if n == 0 { return true }
            if n < 0 { return errno == ECONNRESET }
        }
    }

    private static func checkName(in dir: URL) throws {
        precondition(TailnetController.nodeName(joining: "faro-ipad") == "faro-ipad")
        precondition(TailnetController.nodeName(joining: "faro-iphone") == "faro-ipad", "The name did not stay with the identity")
        try FileManager.default.removeItem(at: dir)
        try Data().write(to: TailnetController.stateDirectory().appendingPathComponent("tailscaled.state"))
        precondition(TailnetController.nodeName(joining: "faro-ipad") == "faro-iphone",
                     "A device that had joined changed its name, and the base would take it for another one")
        try FileManager.default.removeItem(at: dir)
        print("PASS name: an iPad joins as one, and keeps the name it joined with")
    }

    private static func checkJournal(in home: URL) throws {
        let dir = home.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: dir) }
        let old = dir.appendingPathComponent("tailnet.log")
        let older = dir.appendingPathComponent("tailnet.1.log")
        let current = dir.appendingPathComponent("tailnet-timing.log")
        let untouched = dir.appendingPathComponent("unrelated")
        try Data("keep".utf8).write(to: untouched)
        try Data("old log".utf8).write(to: old)
        try FileManager.default.createSymbolicLink(at: older, withDestinationURL: untouched)
        try FileManager.default.createSymbolicLink(at: current, withDestinationURL: untouched)
        TailnetJournal(directory: dir).mark("ignore")
        let data = try Data(contentsOf: untouched)
        precondition(data == Data("keep".utf8) && !FileManager.default.fileExists(atPath: old.path)
                     && !FileManager.default.fileExists(atPath: older.path))
        try FileManager.default.removeItem(at: current)
        let journal = TailnetJournal(directory: dir)
        let line = String(repeating: "x", count: 1024)
        for _ in 0..<550 { journal.mark(line) }
        journal.mark("done")
        let log = try Data(contentsOf: current)
        precondition(log.count <= 512 * 1024 && log.suffix(5) == Data("done\n".utf8))
        try FileManager.default.removeItem(at: current)
        TailnetJournal(directory: dir).mark("front away 5 ms")
        let lines = try String(contentsOf: current, encoding: .utf8).split(separator: "\n").map { $0.components(separatedBy: " faro: ") }
        precondition(lines.map(\.last) == ["launch", "front away 5 ms"])
        for line in lines {
            let at = try Date(line[0], strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true))
            precondition(abs(at.timeIntervalSinceNow) < 5, "A line of the journal does not say when it was")
        }
        precondition(FaroLogSink(verbose: true).logFileHandle == -1 && FaroLogSink(verbose: false).logFileHandle == -1)
        print("PASS journal: dated and bounded timings, retired raw caches, no writes through links")
    }

    private static func exerciseLongWake(first: StartOptions, second: StartOptions) async throws {
        let peer = try WakePeer()
        peerPort(Int32(try await peer.start()))
        defer { holdRefresh(0); peerPort(0); peer.stop() }
        let gate = ForegroundGate(initialForeground: true)
        let controller = TailnetController(foregroundGate: gate, emit: { _ in })
        let host = "192.0.2.1"
        let port: UInt16 = 80
        _ = try await controller.start(first)
        _ = try await controller.connect(host: host, port: port)
        await wake(controller, gate, away: 75)
        let short = try await controller.connect(host: host, port: port)
        let shortReply = try await read(short, path: "alive")
        precondition(shortReply == "alive" && peer.heads == 0, "Start and a 75-second absence do not prepare a HEAD")

        // Hold the health request at the peer. An independent ordinary read can already use the returned port.
        await wake(controller, gate, away: 305)
        peer.holdHeads(true)
        let healthy = try await controller.connect(host: host, port: port)
        try await waitFor { peer.heads == 1 }
        let liveRead = try await read(healthy, path: "alive")
        precondition(liveRead == "alive", "An outstanding HEAD must not delay the first normal route")
        let beforeHealthy = refreshCount()
        let rejectedSocket = Task { try await controller.connect(host: host, port: port, checkTunnel: true) }
        peer.holdHeads(false)
        _ = try await rejectedSocket.value
        precondition(peer.heads == 2 && refreshCount() == beforeHealthy, "A fresh healthy observation rules out repair after a socket timeout")

        await wake(controller, gate, away: 305)
        let beforeLoss = peer.heads
        let repliesBeforeLoss = peer.answeredHeads
        _ = try await controller.connect(host: host, port: port)
        try await waitFor { peer.answeredHeads == repliesBeforeLoss + 1 }
        peer.holdHeads(true)
        holdRefresh(1)
        let lostAfterAnswer = Task { try await controller.connect(host: host, port: port, checkTunnel: true) }
        try await waitFor { refreshCount() == beforeHealthy + 1 }
        precondition(peer.heads == beforeLoss + 2, "A route that fell silent after answering is checked again")
        peer.holdHeads(false)
        holdRefresh(0)
        _ = try await lostAfterAnswer.value
        precondition(peer.heads == beforeLoss + 3, "A confirmed repair reads the fresh route")

        await wake(controller, gate, away: 305)
        let beforeSilence = peer.heads
        let earlierRepairs = refreshCount()
        peer.holdHeads(true)
        holdRefresh(1)
        _ = try await controller.connect(host: host, port: port)
        try await waitFor { peer.heads == beforeSilence + 1 }
        try await Task.sleep(for: .milliseconds(1500))
        precondition(refreshCount() == earlierRepairs, "A speculative HEAD cannot begin recovery by itself")
        let silent = Task { try await controller.connect(host: host, port: port, checkTunnel: true) }
        try await waitFor { refreshCount() == earlierRepairs + 1 }
        precondition(peer.heads == beforeSilence + 1, "The socket timeout reuses the same failed HEAD instead of starting another")
        peer.holdHeads(false)
        holdRefresh(0)
        _ = try await silent.value
        _ = try await controller.connect(host: host, port: port, checkTunnel: true)
        precondition(peer.heads == beforeSilence + 2 && refreshCount() == earlierRepairs + 1,
                     "Recovery confirms with a fresh HEAD and only runs once")

        let checked = peer.heads
        await controller.simulatePath(online: true, signature: "wifi")
        await controller.simulatePath(online: true, signature: "cellular")
        _ = try await controller.connect(host: host, port: port, checkTunnel: true)
        precondition(peer.heads == checked + 1, "A different foreground path deserves its own diagnosis")
        await controller.simulatePath(online: true, signature: "cellular")
        _ = try await controller.connect(host: host, port: port, checkTunnel: true)
        precondition(peer.heads == checked + 1, "Duplicate path notifications do not restart diagnosis")
        await controller.simulatePath(online: false, signature: "offline")
        await controller.simulatePath(online: true, signature: "cellular")
        _ = try await controller.connect(host: host, port: port, checkTunnel: true)
        precondition(peer.heads == checked + 2, "A route restored after being offline gets a fresh diagnosis")

        await wake(controller, gate, away: 305)
        let beforeTransfer = peer.heads
        let repaired = refreshCount()
        peer.holdHeads(true)
        let duringTransfer = try await controller.connect(host: host, port: port)
        try await waitFor { peer.heads == beforeTransfer + 1 }
        let transfer = Task { try await read(duringTransfer, path: "transfer") }
        try await waitFor { peer.transferring }
        _ = try await controller.connect(host: host, port: port, checkTunnel: true)
        precondition(refreshCount() == repaired, "A real transfer protects the route while the HEAD is silent")
        peer.holdHeads(false)
        peer.completeTransfer()
        let received = try await transfer.value
        precondition(received == "beginend", "The transfer is intact across the failed socket")

        await wake(controller, gate, away: 75)
        let draining = try await controller.connect(host: host, port: port)
        let download = Task { try await read(draining, path: "transfer") }
        try await waitFor { peer.transferring }
        setEngineClosed(1)
        let held = try await controller.connect(host: host, port: port, checkTunnel: true)
        precondition(held == draining, "Do not interrupt bytes still draining on a terminated engine")
        peer.completeTransfer()
        let body = try await download.value
        precondition(body == "beginend")
        var replacement = held
        let end = ContinuousClock.now + .seconds(3)
        while replacement == held && ContinuousClock.now < end {
            try await Task.sleep(for: .milliseconds(30))
            replacement = try await controller.connect(host: host, port: port)
        }
        setEngineClosed(0)
        precondition(replacement.secret != held.secret && refreshCount() == repaired,
                     "The first quiet lookup must finish the deferred reopen without a second explicit check")

        await wake(controller, gate, away: 305)
        let beforeExpiry = peer.heads
        peer.holdHeads(true)
        _ = try await controller.connect(host: host, port: port)
        try await waitFor { peer.heads == beforeExpiry + 1 }
        try await Task.sleep(for: .milliseconds(5050))
        peer.holdHeads(false)
        _ = try await controller.connect(host: host, port: port, checkTunnel: true)
        precondition(peer.heads == beforeExpiry + 2 && refreshCount() == repaired, "An expired observation requires a late HEAD, with no blind repair")

        await wake(controller, gate, away: 305)
        let beforeRestart = peer.heads
        peer.holdHeads(true)
        _ = try await controller.connect(host: host, port: port)
        try await waitFor { peer.heads == beforeRestart + 1 }
        try await Task.sleep(for: .milliseconds(1500))
        await controller.stop()
        _ = try await controller.start(first)
        peer.holdHeads(false)
        _ = try await controller.connect(host: host, port: port, checkTunnel: true)
        precondition(peer.heads == beforeRestart + 2 && refreshCount() == repaired,
                     "A new node generation requires a late HEAD even with the same identity")

        await wake(controller, gate, away: 305)
        let beforeReplacement = peer.heads
        peer.holdHeads(true)
        _ = try await controller.connect(host: host, port: port)
        try await waitFor { peer.heads == beforeReplacement + 1 }
        await controller.logout()
        _ = try await controller.start(second)
        peer.holdHeads(false)
        _ = try await controller.connect(host: host, port: port, checkTunnel: true)
        let current = await controller.current
        precondition(peer.heads == beforeReplacement + 2 && refreshCount() == repaired && current.hostname == second.hostname,
                     "A replacement identity gets its own late HEAD and cannot inherit the previous result")
        await controller.stop()
        print("PASS long wake: nonblocking healthy route, positive then silent, one recovery after real silence, active transfer, expiry, generation, identity, and short return")
    }

    private static func wake(_ controller: TailnetController, _ gate: ForegroundGate, away: CFAbsoluteTime) async {
        gate.enterBackground(wall: CFAbsoluteTimeGetCurrent() - away)
        await controller.applicationDidEnterBackground()
        await comeBack(controller)
    }

    /// What the app does as it comes back to the front (FaroTailscalePlugin.load).
    private static func comeBack(_ controller: TailnetController) async {
        let prep = controller.prepareWillEnterForeground()
        guard prep.handled else { return }
        await controller.finishWillEnterForeground(suspended: prep.suspended, online: prep.online, cycle: prep.cycle)
    }

    private static func waitFor(_ condition: () -> Bool) async throws {
        let end = ContinuousClock.now + .seconds(3)
        while !condition() {
            precondition(ContinuousClock.now < end, "The loopback fixture did not receive its request")
            try await Task.sleep(for: .milliseconds(5))
        }
    }

    private static func read(_ endpoint: (port: UInt16, secret: String), path: String) async throws -> String {
        var url = URLComponents()
        url.scheme = "http"
        url.host = "127.0.0.1"
        url.port = Int(endpoint.port)
        url.path = "/\(path)"
        url.queryItems = [URLQueryItem(name: "_ft", value: endpoint.secret)]
        let session = URLSession(configuration: .ephemeral)
        defer { session.invalidateAndCancel() }
        let (data, _) = try await session.data(from: url.url!)
        return String(decoding: data, as: UTF8.self)
    }
}
