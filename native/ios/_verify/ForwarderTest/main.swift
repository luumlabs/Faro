// Runtime test for the iPhone's LoopbackForwarder.swift, run on macOS.
//
// The tailnet dial is replaced by a fake that returns one end of an
// AF_UNIX socketpair (exactly what libtailscale's tailscale_dial returns)
// with a peer thread on the other end. Exercises: bidirectional piping,
// large payloads/backpressure, half-close in both directions, many
// concurrent connections, dial failure, loopback-only binding, cleanup;
// and the defenses: no dial without the listener's secret in the first
// request line, the auth deadline, the pending cap, idle timeout, and moving
// to a fresh port and secret after a (simulated) suspension; and the trips it
// spares: the page's permission questions, and connections dialed ahead.
//
// Built and run by ../verify.sh.

import Darwin
import Foundation
import os

enum PeerMode: Sendable {
    case echo           // echo everything; on EOF shut down write side
    case greetAndClose  // send a greeting, then EOF, then drain
    case refuse         // dial fails
}

struct DialRefused: Error {}

/// Every dial the forwarder makes (it must make none for refused connections).
let dials = OSAllocatedUnfairLock(initialState: 0)

// The Go end of a production stream uses the runtime poller. Mirror it on the
// read side of the fixture while retaining blocking writes for backpressure.
func readPeer(_ fd: Int32, into buffer: inout [UInt8]) -> Int {
    while true {
        let n = recv(fd, &buffer, buffer.count, MSG_DONTWAIT)
        if n >= 0 { return n }
        if errno == EINTR { continue }
        guard errno == EAGAIN || errno == EWOULDBLOCK else { return -1 }
        var event = pollfd(fd: fd, events: Int16(POLLIN), revents: 0)
        if poll(&event, 1, -1) < 0 && errno != EINTR { return -1 }
    }
}

func makeDialer(_ mode: PeerMode) -> StreamDialer {
    return { host, port in
        dials.withLock { $0 += 1 }
        if mode == .refuse { throw DialRefused() }
        var fds: [Int32] = [0, 0]
        guard socketpair(AF_UNIX, SOCK_STREAM, 0, &fds) == 0 else { throw POSIXError(.EIO) }
        let peer = fds[1]
        var on: Int32 = 1
        setsockopt(peer, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
        Thread.detachNewThread {
            var buf = [UInt8](repeating: 0, count: 32 * 1024)
            switch mode {
            case .echo:
                outer: while true {
                    let n = readPeer(peer, into: &buf)
                    if n <= 0 { break }
                    var off = 0
                    while off < n {
                        let w = buf.withUnsafeBytes { write(peer, $0.baseAddress! + off, n - off) }
                        if w <= 0 { break outer }
                        off += w
                    }
                }
                shutdown(peer, SHUT_WR)
                close(peer)
            case .greetAndClose:
                let msg = Array("hello from \(host):\(port)\n".utf8)
                _ = write(peer, msg, msg.count)
                shutdown(peer, SHUT_WR)
                while readPeer(peer, into: &buf) > 0 {}
                close(peer)
            case .refuse:
                close(peer)
            }
        }
        return fds[0]
    }
}

func connectLoopback(_ port: UInt16) -> Int32 {
    let s = socket(AF_INET, SOCK_STREAM, 0)
    var addr = sockaddr_in()
    addr.sin_family = sa_family_t(AF_INET)
    addr.sin_port = port.bigEndian
    addr.sin_addr.s_addr = inet_addr("127.0.0.1")
    let rc = withUnsafePointer(to: &addr) {
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
            Darwin.connect(s, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
        }
    }
    precondition(rc == 0, "connect failed: \(String(cString: strerror(errno)))")
    var on: Int32 = 1
    setsockopt(s, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
    var tv = timeval(tv_sec: 20, tv_usec: 0)
    setsockopt(s, SOL_SOCKET, SO_RCVTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
    return s
}

func readAll(_ s: Int32) -> (Data, Int32) {
    var out = Data()
    var buf = [UInt8](repeating: 0, count: 64 * 1024)
    while true {
        let n = read(s, &buf, buf.count)
        if n > 0 { out.append(buf, count: n); continue }
        return (out, n == 0 ? 0 : errno)
    }
}

/// Sends payload, half-closes, reads the echo until EOF.
func echoRoundTrip(port: UInt16, payload: Data) -> Bool {
    let s = connectLoopback(port)
    defer { close(s) }
    let writer = Thread {
        payload.withUnsafeBytes { raw in
            var off = 0
            while off < raw.count {
                let w = write(s, raw.baseAddress! + off, min(raw.count - off, 128 * 1024))
                if w <= 0 { break }
                off += w
            }
        }
        shutdown(s, SHUT_WR)
    }
    writer.start()
    let (got, err) = readAll(s)
    return err == 0 && got == payload
}

func randomData(_ n: Int) -> Data {
    var d = Data(count: n)
    d.withUnsafeMutableBytes { arc4random_buf($0.baseAddress!, n) }
    return d
}

/// Runs blocking client I/O on its own thread (not GCD, so 100 blocked
/// clients cannot starve the dispatch pool the forwarder runs on).
func background<T: Sendable>(_ body: @escaping @Sendable () -> T) async -> T {
    await withCheckedContinuation { cont in
        Thread.detachNewThread { cont.resume(returning: body()) }
    }
}

nonisolated(unsafe) var failures = 0
func check(_ ok: Bool, _ name: String) {
    print("\(ok ? "PASS" : "FAIL")  \(name)")
    if !ok { failures += 1 }
}

func waitUntil(_ timeout: TimeInterval, _ cond: () -> Bool) -> Bool {
    let deadline = Date().addingTimeInterval(timeout)
    while Date() < deadline {
        if cond() { return true }
        usleep(20_000)
    }
    return cond()
}

func lsofListen(_ port: UInt16) -> String {
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/usr/sbin/lsof")
    p.arguments = ["-nP", "-a", "-p", "\(getpid())", "-iTCP:\(port)", "-sTCP:LISTEN"]
    let pipe = Pipe()
    p.standardOutput = pipe
    p.standardError = FileHandle.nullDevice
    try? p.run()
    p.waitUntilExit()
    return String(decoding: pipe.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
}

signal(SIGPIPE, SIG_IGN)

/// The first request line the WebView sends, with the tunnel secret.
func head(_ secret: String, path: String = "/api/state") -> Data {
    Data("GET \(path)?_ft=\(secret) HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n".utf8)
}

/// Connects, sends `bytes` (no half-close), and returns whether the forwarder
/// closed the connection on its own within `timeout` seconds.
func closedByForwarder(port: UInt16, bytes: Data, timeout: Int = 5) -> Bool {
    let s = connectLoopback(port)
    defer { close(s) }
    var tv = timeval(tv_sec: timeout, tv_usec: 0)
    setsockopt(s, SOL_SOCKET, SO_RCVTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
    if !bytes.isEmpty {
        _ = bytes.withUnsafeBytes { write(s, $0.baseAddress!, bytes.count) }
    }
    var buf = [UInt8](repeating: 0, count: 1024)
    while true {
        let n = read(s, &buf, buf.count)
        if n == 0 { return true }                 // EOF: closed
        if n < 0 { return errno == ECONNRESET }   // reset: closed; timeout: not closed
    }
}

func canConnect(_ port: UInt16) -> Bool {
    let s = socket(AF_INET, SOCK_STREAM, 0)
    defer { close(s) }
    var addr = sockaddr_in()
    addr.sin_family = sa_family_t(AF_INET)
    addr.sin_port = port.bigEndian
    addr.sin_addr.s_addr = inet_addr("127.0.0.1")
    let rc = withUnsafePointer(to: &addr) {
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.connect(s, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) }
    }
    return rc == 0
}

// 1. echo forwarder (roomy limits: this part is about piping at scale)
var roomy = ForwarderLimits()
roomy.spares = 0
roomy.maxPending = 128
roomy.maxConnections = 128
let echoFwd = LoopbackForwarder(remoteHost: "faro-mac", remotePort: 80, dial: makeDialer(.echo), limits: roomy)
let ep = try await echoFwd.endpoint()
let port = ep.port
check(port > 0 && ep.secret.count == 64, "listener started on 127.0.0.1:\(port) with a 32-byte secret")

let listen = lsofListen(port)
check(listen.contains("127.0.0.1:\(port)") && !listen.contains("*:\(port)"), "bound to loopback only")

let again = try await echoFwd.endpoint()
check(again.port == port && again.secret == ep.secret, "endpoint() is stable while nothing happened")

let small = head(ep.secret)
check(await background { echoRoundTrip(port: port, payload: small) }, "small request echoed, half-close propagated both ways")
let shortRequests = await background {
    (0..<128).allSatisfy { _ in echoRoundTrip(port: port, payload: small) }
}
check(shortRequests && waitUntil(3) { echoFwd.activeConnections == 0 }, "128 short requests close both ways and release every stream")

let big = head(ep.secret) + randomData(8 * 1024 * 1024)
let t0 = Date()
check(await background { echoRoundTrip(port: port, payload: big) },
      "8 MiB echoed intact (\(String(format: "%.2f", Date().timeIntervalSince(t0)))s)")

let concurrent = 100
let t1 = Date()
let secret = ep.secret
let results = await withTaskGroup(of: Bool.self) { group in
    for _ in 0..<concurrent {
        group.addTask { await background { echoRoundTrip(port: port, payload: head(secret) + randomData(256 * 1024)) } }
    }
    var ok = 0
    for await r in group where r { ok += 1 }
    return ok
}
check(results == concurrent, "\(results)/\(concurrent) concurrent 256 KiB connections echoed (\(String(format: "%.2f", Date().timeIntervalSince(t1)))s)")

// Keep-alive style: the secret only in the first request; no half-close.
let keepAlive = await background { () -> Bool in
    let s = connectLoopback(port)
    defer { close(s) }
    for i in 0..<20 {
        let msg = Array((i == 0 ? head(secret) : Data("ping \(i)\n".utf8)))
        guard write(s, msg, msg.count) == msg.count else { return false }
        var buf = [UInt8](repeating: 0, count: msg.count)
        var got = 0
        while got < msg.count {
            let n = buf.withUnsafeMutableBytes { read(s, $0.baseAddress! + got, msg.count - got) }
            if n <= 0 { return false }
            got += n
        }
        if buf != msg { return false }
    }
    return true
}
check(keepAlive, "20 request/response round trips on one connection")

check(waitUntil(3) { echoFwd.activeConnections == 0 }, "all piped connections cleaned up (active=\(echoFwd.activeConnections))")

// 2. who may use the tunnel: the secret in the first request line, nothing else
let before = dials.withLock { $0 }
check(await background { closedByForwarder(port: port, bytes: Data("GET /api/state HTTP/1.1\r\nHost: x\r\n\r\n".utf8)) }, "no secret: closed")
check(await background { closedByForwarder(port: port, bytes: head(String(repeating: "0", count: 64))) }, "wrong secret: closed")
check(await background { closedByForwarder(port: port, bytes: Data("GET /api/state HTTP/1.1\r\nX-Ft: \(secret)\r\n\r\n".utf8)) }, "secret in a header, not the request line: closed")
check(await background { closedByForwarder(port: port, bytes: Data("\(secret)\r\n".utf8)) }, "not HTTP: closed")
check(await background { closedByForwarder(port: port, bytes: Data(repeating: 0x41, count: 9000)) }, "no line end within 8 KiB: closed")
check(dials.withLock { $0 } == before, "none of them was dialed through the tailnet")

// 3. remote closes first: client must see data then EOF while its write side is still open
let greetFwd = LoopbackForwarder(remoteHost: "faro-mac", remotePort: 8080, dial: makeDialer(.greetAndClose))
let gep = try await greetFwd.endpoint()
let greeting = await background { () -> (Data, Int32) in
    let s = connectLoopback(gep.port)
    defer { close(s) }
    let h = head(gep.secret)
    _ = h.withUnsafeBytes { write(s, $0.baseAddress!, h.count) }
    let r = readAll(s)
    // Our write side is still open: the forwarder must accept it without error.
    let msg = Array("bye".utf8)
    _ = write(s, msg, msg.count)
    return r
}
check(greeting.1 == 0 && String(decoding: greeting.0, as: UTF8.self) == "hello from faro-mac:8080\n",
      "remote EOF delivered as FIN to local client")
check(waitUntil(3) { greetFwd.activeConnections == 0 }, "greet connections cleaned up")

// 4. dial failure: local client gets EOF/reset quickly
let refuseFwd = LoopbackForwarder(remoteHost: "nowhere", remotePort: 1, dial: makeDialer(.refuse))
let rep = try await refuseFwd.endpoint()
let t2 = Date()
check(await background { closedByForwarder(port: rep.port, bytes: head(rep.secret)) } && Date().timeIntervalSince(t2) < 3, "dial failure closes the local connection")

// 5. deadlines and caps
var tight = ForwarderLimits()
tight.spares = 0
tight.authTimeout = 0.3
tight.maxPending = 4
tight.idleTimeout = 0.4
tight.retireGrace = 0.3
let tightFwd = LoopbackForwarder(remoteHost: "faro-mac", remotePort: 80, dial: makeDialer(.echo), limits: tight)
let tep = try await tightFwd.endpoint()
let t3 = Date()
check(await background { closedByForwarder(port: tep.port, bytes: Data()) } && Date().timeIntervalSince(t3) < 2, "a connection that says nothing is closed after the auth deadline")

// Five silent connections against a waiting room of four: the oldest goes first, and Faro's own still gets in.
let silent = (0..<5).map { _ in connectLoopback(tep.port) }
usleep(100_000)
var eof = [UInt8](repeating: 0, count: 1)
var tv = timeval(tv_sec: 0, tv_usec: 100_000)
setsockopt(silent[0], SOL_SOCKET, SO_RCVTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
check(read(silent[0], &eof, 1) == 0, "pending cap: the oldest unidentified connection is dropped")
let tsecret = tep.secret
check(await background { echoRoundTrip(port: tep.port, payload: head(tsecret)) }, "…and an identified one still goes through")
silent.forEach { close($0) }

// Idle: identified, then quiet.
let idle = await background { () -> Bool in
    let s = connectLoopback(tep.port)
    defer { close(s) }
    let h = head(tsecret)
    _ = h.withUnsafeBytes { write(s, $0.baseAddress!, h.count) }
    var buf = [UInt8](repeating: 0, count: 4096)
    var got = 0
    while got < h.count {
        let n = read(s, &buf, buf.count)
        if n <= 0 { return false }
        got += n
    }
    let start = Date()
    let n = read(s, &buf, buf.count) // nothing more: the forwarder closes it
    return n == 0 && Date().timeIntervalSince(start) < 3
}
check(idle, "an idle connection is closed")

// 6. after a possible suspension: a fresh port and a fresh secret, never the old ones
tightFwd.markStale()
let moved = try await tightFwd.endpoint()
check(moved.port != tep.port && moved.secret != tep.secret, "markStale(): endpoint() moves to a new port \(moved.port) with a new secret")
check(await background { closedByForwarder(port: moved.port, bytes: head(tsecret)) }, "the old secret does not open the new port")
let msecret = moved.secret
check(await background { echoRoundTrip(port: moved.port, payload: head(msecret)) }, "the new pair works")
let oldPort = tep.port
check(waitUntil(3) { !canConnect(oldPort) }, "the old port stops listening after the grace period")

// A real suspension (SIGSTOP, then SIGCONT from a helper): the heartbeat sees the gap.
var hb = ForwarderLimits()
hb.spares = 0
hb.heartbeat = 0.1
hb.suspendGap = 0.5
hb.busyGrace = 0.3
let hbFwd = LoopbackForwarder(remoteHost: "faro-mac", remotePort: 80, dial: makeDialer(.echo), limits: hb)
let hbBefore = try await hbFwd.endpoint()
usleep(300_000)
check((try await hbFwd.endpoint()).port == hbBefore.port, "no gap: same port")
let waker = Process()
waker.executableURL = URL(fileURLWithPath: "/bin/sh")
waker.arguments = ["-c", "sleep 1.2; kill -CONT \(getpid())"]
try waker.run()
kill(getpid(), SIGSTOP)
waker.waitUntilExit()
let hbAfter = try await hbFwd.endpoint()
check(hbAfter.port != hbBefore.port && hbAfter.secret != hbBefore.secret, "after being stopped 1.2 s: a fresh port and secret")

// resetConnections() (network cut/switch, a fresh forwarder asked for): closes the quiet piped connections
// immediately, leaves one that is moving bytes to finish (a download on a slow link), AND rotates the port.
let resetBefore = try await hbFwd.endpoint()
func identified(_ port: UInt16, _ secret: String) -> Int32 {
    let s = connectLoopback(port)
    let h = head(secret)
    _ = h.withUnsafeBytes { write(s, $0.baseAddress!, h.count) }
    var buf = [UInt8](repeating: 0, count: 1024)
    precondition(read(s, &buf, buf.count) > 0, "echoed")
    return s
}
let quietSock = identified(resetBefore.port, resetBefore.secret)
usleep(600_000) // quiet for longer than busyGrace
let busySock = identified(resetBefore.port, resetBefore.secret) // bytes just moved
hbFwd.resetConnections()
var probeBuf = [UInt8](repeating: 0, count: 1024)
var shortWait = timeval(tv_sec: 2, tv_usec: 0)
setsockopt(quietSock, SOL_SOCKET, SO_RCVTIMEO, &shortWait, socklen_t(MemoryLayout<timeval>.size))
check(read(quietSock, &probeBuf, probeBuf.count) <= 0, "resetConnections() closes a quiet piped connection immediately")
close(quietSock)
let more = Data("still here".utf8)
_ = more.withUnsafeBytes { write(busySock, $0.baseAddress!, more.count) }
let stillEchoed = read(busySock, &probeBuf, probeBuf.count)
check(stillEchoed == more.count && Data(probeBuf[0..<max(0, stillEchoed)]) == more, "resetConnections() leaves a connection that is moving bytes to finish")
close(busySock)
let resetAfter = try await hbFwd.endpoint()
check(resetAfter.port != resetBefore.port && resetAfter.secret != resetBefore.secret, "resetConnections() rotates to a fresh port and secret")

// A short-wake probe lost its pong. Start a new HTTP pool without disrupting even a temporarily quiet transfer.
let oldStream = identified(resetAfter.port, resetAfter.secret)
usleep(600_000)
async let a = hbFwd.endpoint(replacing: resetAfter.port)
async let b = hbFwd.endpoint(replacing: resetAfter.port)
let (freshA, freshB) = try await (a, b)
check(freshA == freshB && freshA.port != resetAfter.port && freshA.secret != resetAfter.secret, "simultaneous requests replace the observed port once")
let late = try await hbFwd.endpoint(replacing: resetAfter.port)
check(late == freshA, "a late report about the old port does not rotate again")
_ = more.withUnsafeBytes { write(oldStream, $0.baseAddress!, more.count) }
let echoedAfterRotation = read(oldStream, &probeBuf, probeBuf.count)
check(echoedAfterRotation == more.count && Data(probeBuf.prefix(more.count)) == more, "a quiet transfer continues through the old listener after rotation")
close(oldStream)

// 7. while the node wakes (the hold). WireGuard starts its handshake behind the first packet it is given; sent
// before the node has looked for its paths again it is lost, and no other can follow for 5 s. So until the wake is
// done, nothing of the connections from before goes out through the tunnel, and nothing new is dialed through it.

/// Whether the node is being woken, as this fixture says.
final class Wake: Sendable {
    private let on = OSAllocatedUnfairLock(initialState: false)
    var under: Bool { on.withLock { $0 } }
    func set(_ v: Bool) { on.withLock { $0 = v } }
}

/// The tunnel side: every dial, every byte that reached the peer, and every end of a stream (a FIN through the node).
final class Tunnel: Sendable {
    private struct Seen { var dials = 0, bytes = 0, ends = 0 }
    private let seen = OSAllocatedUnfairLock(initialState: Seen())
    /// How long a dial takes to connect.
    private let dialTakes: TimeInterval
    var dials: Int { seen.withLock { $0.dials } }
    var bytes: Int { seen.withLock { $0.bytes } }
    var ends: Int { seen.withLock { $0.ends } }

    init(dialTakes: TimeInterval = 0) { self.dialTakes = dialTakes }

    /// An echo peer that counts what reaches it.
    func dial() throws -> Int32 {
        seen.withLock { $0.dials += 1 }
        if dialTakes > 0 { usleep(UInt32(dialTakes * 1_000_000)) }
        var fds: [Int32] = [0, 0]
        guard socketpair(AF_UNIX, SOCK_STREAM, 0, &fds) == 0 else { throw POSIXError(.EIO) }
        let peer = fds[1]
        var on: Int32 = 1
        setsockopt(peer, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
        Thread.detachNewThread { [self] in
            var buf = [UInt8](repeating: 0, count: 32 * 1024)
            outer: while true {
                let n = readPeer(peer, into: &buf)
                if n <= 0 { break }
                seen.withLock { $0.bytes += n }
                var off = 0
                while off < n {
                    let w = buf.withUnsafeBytes { write(peer, $0.baseAddress! + off, n - off) }
                    if w <= 0 { break outer }
                    off += w
                }
            }
            seen.withLock { $0.ends += 1 }
            close(peer)
        }
        return fds[0]
    }
}

struct Holding {
    let fwd: LoopbackForwarder
    let tunnel: Tunnel
    let wake: Wake
    /// No path at all: the tunnel ends wait for one as they wait for a wake (ForegroundGate.holdsEnds).
    let noPath: Wake
    let port: UInt16
    let secret: String
}

/// A forwarder whose wake, and whose path, this fixture turns on and off (`busyGrace` 0.3 s).
func holding(limit: TimeInterval = 4, dialTakes: TimeInterval = 0) async throws -> Holding {
    var l = ForwarderLimits()
    l.spares = 0
    l.busyGrace = 0.3
    l.holdLimit = limit
    let tunnel = Tunnel(dialTakes: dialTakes), wake = Wake(), noPath = Wake()
    let fwd = LoopbackForwarder(remoteHost: "faro-mac", remotePort: 80, dial: { _, _ in try tunnel.dial() }, limits: l,
                                hold: { wake.under }, holdEnds: { wake.under || noPath.under })
    let ep = try await fwd.endpoint()
    return Holding(fwd: fwd, tunnel: tunnel, wake: wake, noPath: noPath, port: ep.port, secret: ep.secret)
}

/// Whether the forwarder closed `s` towards the page within `seconds` (a timeout is not a close).
func closedToPage(_ s: Int32, within seconds: Int = 2) -> Bool {
    var tv = timeval(tv_sec: seconds, tv_usec: 0)
    setsockopt(s, SOL_SOCKET, SO_RCVTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
    var b = [UInt8](repeating: 0, count: 256)
    let n = read(s, &b, b.count)
    return n == 0 || (n < 0 && errno == ECONNRESET)
}

/// What comes back on `s` within `seconds`, or nothing.
func answer(_ s: Int32, within seconds: Int = 2) -> Data {
    var tv = timeval(tv_sec: seconds, tv_usec: 0)
    setsockopt(s, SOL_SOCKET, SO_RCVTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
    var b = [UInt8](repeating: 0, count: 1024)
    let n = read(s, &b, b.count)
    return n > 0 ? Data(b[0..<n]) : Data()
}

func say(_ s: Int32, _ bytes: Data) {
    _ = bytes.withUnsafeBytes { write(s, $0.baseAddress!, bytes.count) }
}

// With no wake under way a reset closes both ends at once, as it always did.
do {
    let h = try await holding()
    let quiet = identified(h.port, h.secret)
    usleep(500_000)
    h.fwd.resetConnections()
    check(closedToPage(quiet) && waitUntil(1) { h.tunnel.ends == 1 } && h.fwd.parkedCount == 0,
          "no wake under way: a reset closes a quiet connection at both ends at once")
    close(quiet)
    h.fwd.stop()
}

// The page closes its old socket the instant the app is back: it says its goodbye on it, or just ends it. That can
// reach the forwarder before the reset does.
do {
    let h = try await holding()
    let spoken = identified(h.port, h.secret), ended = identified(h.port, h.secret)
    let said = h.tunnel.bytes
    usleep(500_000) // from before: nothing moved on them lately
    h.wake.set(true)
    let bye = Data("adios".utf8)
    say(spoken, bye)
    shutdown(ended, SHUT_WR)
    usleep(100_000) // well inside busyGrace: words that wait are not a sign of life
    h.fwd.resetConnections()
    check(closedToPage(spoken) && closedToPage(ended), "the node wakes: a connection from before that the page speaks on, or ends, is still quiet for the reset, and closed towards the page")
    check(waitUntil(2) { h.fwd.parkedCount == 2 } && h.tunnel.ends == 0, "…their tunnel ends kept")
    usleep(300_000)
    check(h.tunnel.bytes == said && h.tunnel.ends == 0, "…and nothing of them goes out through the tunnel: not a byte, not an end of stream")
    h.wake.set(false)
    check(waitUntil(2) { h.tunnel.ends == 2 && h.fwd.parkedCount == 0 }, "the wake is done: the tunnel ends are let go")
    check(h.tunnel.bytes == said, "…and what was said on a connection the reset closed was never sent")
    close(spoken)
    close(ended)
    h.fwd.stop()
}

// With no reset on its way nothing is lost: the words go on when the wake is done.
do {
    let h = try await holding()
    let spoken = identified(h.port, h.secret), ended = identified(h.port, h.secret)
    let said = h.tunnel.bytes
    usleep(500_000)
    h.wake.set(true)
    let word = Data("sigo aqui".utf8)
    say(spoken, word)
    shutdown(ended, SHUT_WR)
    usleep(300_000)
    let quietMeanwhile = h.tunnel.bytes == said && h.tunnel.ends == 0 && h.fwd.parkedCount == 0
    h.wake.set(false)
    check(quietMeanwhile && answer(spoken) == word, "a wake with no reset: what the page said waits, and is sent and answered when the wake is done")
    check(closedToPage(ended) && waitUntil(2) { h.tunnel.ends == 1 }, "…and the end of a stream is passed on then")
    let again = Data("otra vez".utf8)
    say(spoken, again)
    check(answer(spoken) == again, "…the connection goes on as it was")
    close(spoken)
    close(ended)
    h.fwd.stop()
}

// The reset the controller asks for when the app is back (the wake is already under way).
do {
    let h = try await holding()
    let quiet = identified(h.port, h.secret)
    usleep(500_000)
    let busy = identified(h.port, h.secret) // bytes just moved
    h.wake.set(true)
    let asked = Date()
    h.fwd.resetConnections()
    let shut = closedToPage(quiet)
    check(shut && Date().timeIntervalSince(asked) < 1, "a reset asked while the node wakes closes a quiet connection towards the page at once")
    check(waitUntil(2) { h.fwd.parkedCount == 1 } && h.tunnel.ends == 0, "…and keeps its tunnel end")
    let more = Data("still here".utf8)
    say(busy, more)
    check(answer(busy) == more, "…while one that is moving bytes keeps flowing through the tunnel")
    usleep(300_000)
    check(h.tunnel.ends == 0 && h.fwd.parkedCount == 1, "the tunnel end waits for as long as the wake lasts")
    h.wake.set(false)
    check(waitUntil(2) { h.tunnel.ends == 1 && h.fwd.parkedCount == 0 }, "…and is let go when it is done")
    close(quiet)
    close(busy)
    h.fwd.stop()
}

// Something new asked of a listener while the node wakes (a request the page already had on its way).
do {
    let h = try await holding()
    h.wake.set(true)
    let taken = connectLoopback(h.port)
    say(taken, head(h.secret))
    usleep(150_000) // identified: its dial waits
    h.fwd.resetConnections()
    check(closedToPage(taken), "a connection whose dial waits for the wake is closed by a reset")
    let fresh = connectLoopback(h.port)
    say(fresh, head(h.secret))
    usleep(300_000)
    check(h.tunnel.dials == 0, "nothing is dialed through the tunnel while the node wakes")
    h.wake.set(false)
    check(answer(fresh) == head(h.secret), "the wake is done: the new connection is dialed, and works")
    usleep(200_000)
    check(h.tunnel.dials == 1, "…and the one the reset took meanwhile is never dialed")
    close(taken)
    close(fresh)
    h.fwd.stop()
}

// A connection the reset closes while it is still being dialed: the end its dial brings is kept like the others.
do {
    let h = try await holding(dialTakes: 0.5)
    let taken = connectLoopback(h.port)
    say(taken, head(h.secret))
    usleep(150_000) // identified, and its dial is on its way
    h.wake.set(true)
    h.fwd.resetConnections()
    check(closedToPage(taken) && h.tunnel.dials == 1, "a connection that is being dialed when the node wakes is closed by the reset")
    check(waitUntil(2) { h.fwd.parkedCount == 1 } && h.tunnel.ends == 0, "…and the end its dial brings is kept, not closed through the node that wakes")
    h.wake.set(false)
    check(waitUntil(2) { h.tunnel.ends == 1 && h.fwd.parkedCount == 0 }, "…until the wake is done")
    close(taken)
    h.fwd.stop()
}

// With no path at all the tunnel end of a closed connection waits for one, as it waits for a wake: its FIN would
// reach nobody and could still be the handshake that is lost. Nothing else waits for a path.
do {
    let h = try await holding()
    let quiet = identified(h.port, h.secret)
    usleep(500_000)
    h.noPath.set(true)
    h.fwd.resetConnections()
    check(closedToPage(quiet) && waitUntil(2) { h.fwd.parkedCount == 1 } && h.tunnel.ends == 0,
          "no path: a reset closes a quiet connection towards the page at once and keeps its tunnel end")
    let moved = try await h.fwd.endpoint()
    let fresh = connectLoopback(moved.port)
    let began = Date()
    say(fresh, head(moved.secret))
    check(answer(fresh) == head(moved.secret) && Date().timeIntervalSince(began) < 1,
          "…while a new connection is dialed at once: what the phone says of its path can be out of date")
    let word = Data("sigo".utf8)
    say(fresh, word)
    check(answer(fresh) == word && h.tunnel.ends == 0 && h.fwd.parkedCount == 1, "…and its words go; the end from before still waits")
    h.noPath.set(false)
    check(waitUntil(2) { h.tunnel.ends == 1 && h.fwd.parkedCount == 0 }, "the path is back: the tunnel end is let go")
    close(quiet)
    close(fresh)
    h.fwd.stop()
}

// …and a path that never comes back keeps a tunnel end no longer than a wake that never ends.
do {
    let h = try await holding(limit: 1)
    let quiet = identified(h.port, h.secret)
    usleep(500_000)
    h.noPath.set(true)
    let began = Date()
    h.fwd.resetConnections()
    _ = closedToPage(quiet)
    let let_go = waitUntil(3) { h.tunnel.ends == 1 && h.fwd.parkedCount == 0 }
    let waited = Date().timeIntervalSince(began)
    check(let_go && waited > 0.8 && waited < 2.5, "no path for long: the tunnel end is kept for the limit and no longer (\(String(format: "%.2f", waited)) s)")
    close(quiet)
    h.fwd.stop()
}

// A wake that never ends holds nothing for longer than `holdLimit`.
do {
    let h = try await holding(limit: 1)
    let quiet = identified(h.port, h.secret)
    usleep(500_000)
    h.wake.set(true)
    h.fwd.resetConnections()
    _ = closedToPage(quiet)
    let fresh = connectLoopback(h.port)
    let began = Date()
    say(fresh, head(h.secret))
    let got = answer(fresh, within: 4)
    let waited = Date().timeIntervalSince(began)
    check(got == head(h.secret) && waited > 0.8 && waited < 3, "a wake that never ends holds a new dial for the limit and no longer (\(String(format: "%.2f", waited)) s)")
    check(waitUntil(2) { h.tunnel.ends == 1 && h.fwd.parkedCount == 0 }, "…and lets the kept tunnel ends go after it")
    close(quiet)
    close(fresh)
    h.fwd.stop()
}

// …nor the words of a connection from before.
do {
    let h = try await holding(limit: 1)
    let spoken = identified(h.port, h.secret)
    usleep(500_000)
    h.wake.set(true)
    let began = Date()
    let word = Data("sigo".utf8)
    say(spoken, word)
    let got = answer(spoken, within: 4)
    let waited = Date().timeIntervalSince(began)
    check(got == word && waited > 0.8 && waited < 3, "…nor the words of a connection from before (\(String(format: "%.2f", waited)) s)")
    close(spoken)
    h.fwd.stop()
}

// stop() keeps nothing.
do {
    let h = try await holding()
    let quiet = identified(h.port, h.secret)
    usleep(500_000)
    let live = identified(h.port, h.secret) // bytes just moved: the reset leaves it, and it is open when the forwarder stops
    h.wake.set(true)
    h.fwd.resetConnections()
    _ = closedToPage(quiet)
    let kept = waitUntil(2) { h.fwd.parkedCount == 1 } && h.tunnel.ends == 0
    h.fwd.stop()
    check(kept && waitUntil(1) { h.tunnel.ends == 2 }, "stop() lets go of every tunnel end, kept or still open, wake or no wake")
    close(quiet)
    close(live)
}

// 8. whether the page may send a request (OPTIONS): the app's own is answered here, whatever it asks
do {
    let tunnel = Tunnel()
    var l = ForwarderLimits()
    l.spares = 0
    let fwd = LoopbackForwarder(remoteHost: "faro-mac", remotePort: 80, dial: { _, _ in try tunnel.dial() }, limits: l)
    let ep = try await fwd.endpoint()
    func question(_ origin: String, secret: String, rest: String = "Access-Control-Request-Method: PATCH\r\nAccess-Control-Request-Headers: authorization, x-new\r\n") -> Data {
        Data("OPTIONS /api/state?a=1&_ft=\(secret) HTTP/1.1\r\nHost: 127.0.0.1\r\nOrigin: \(origin)\r\n\(rest)\r\n".utf8)
    }
    let mine = question("capacitor://localhost", secret: ep.secret), unknown = question("capacitor://localhost", secret: String(repeating: "0", count: 64))
    let yes = Data("HTTP/1.1 204 No Content\r\nAccess-Control-Allow-Origin: capacitor://localhost\r\nAccess-Control-Allow-Methods: PATCH\r\nAccess-Control-Allow-Headers: authorization, x-new\r\nAccess-Control-Max-Age: 600\r\n\r\n".utf8)
    let s = connectLoopback(ep.port)
    say(s, mine.prefix(90)) // in two pieces
    usleep(50_000)
    say(s, mine.dropFirst(90))
    check(answer(s) == yes && tunnel.dials == 0, "the app's page asks whether it may send a request: yes, with nothing dialed through the tunnel")
    say(s, head(ep.secret))
    check(answer(s) == head(ep.secret) && tunnel.dials == 1, "…and the request itself follows on the same connection")
    let sent = tunnel.bytes
    say(s, mine)
    check(answer(s) == yes && tunnel.bytes == sent, "…where the next question is answered here too")
    say(s, head(ep.secret, path: "/api/asks"))
    check(answer(s) == head(ep.secret, path: "/api/asks") && tunnel.dials == 1, "…and the next request goes to the base")
    say(s, mine + head(ep.secret))
    check(answer(s) == mine + head(ep.secret), "one with something behind it is for the base, in its order")
    close(s)
    check(await background { closedByForwarder(port: ep.port, bytes: unknown) } && tunnel.dials == 1, "without the secret nobody is answered")
    var passed = 0
    for other in [question("null", secret: ep.secret), question("http://evil.example", secret: ep.secret), question("capacitor://localhost", secret: ep.secret, rest: "")]
    where await background({ echoRoundTrip(port: ep.port, payload: other) }) { passed += 1 }
    check(passed == 3 && tunnel.dials == 4, "any other page, or an OPTIONS that asks for nothing, is for the base to answer")
    fwd.stop()
}

// 9. connections dialed ahead of what the page asks for next
func ahead(dialTakes: TimeInterval = 0.2, spareTime: TimeInterval = 10) async throws -> Holding {
    var l = ForwarderLimits()
    l.spares = 3
    l.spareTime = spareTime
    l.heartbeat = 0.1
    let tunnel = Tunnel(dialTakes: dialTakes), wake = Wake(), noPath = Wake()
    let fwd = LoopbackForwarder(remoteHost: "faro-mac", remotePort: 80, dial: { _, _ in try tunnel.dial() }, limits: l, hold: { wake.under })
    let ep = try await fwd.endpoint()
    return Holding(fwd: fwd, tunnel: tunnel, wake: wake, noPath: noPath, port: ep.port, secret: ep.secret)
}
do {
    let h = try await ahead()
    let first = identified(h.port, h.secret)
    check(waitUntil(2) { h.tunnel.dials == 4 }, "the first connection that gets through brings three more along")
    usleep(400_000) // they are open
    let began = Date()
    let next = await withTaskGroup(of: Bool.self) { group in
        for _ in 0..<3 { group.addTask { await background { echoRoundTrip(port: h.port, payload: head(h.secret)) } } }
        var ok = true
        for await one in group where !one { ok = false }
        return ok
    }
    let took = Date().timeIntervalSince(began)
    check(next && took < 0.15 && h.tunnel.dials == 4, "…and the next three requests wait for no dial (\(Int(took * 1000)) ms)")
    check(await background { echoRoundTrip(port: h.port, payload: head(h.secret)) } && h.tunnel.dials == 5, "…the one after them dials its own, and brings no more")
    close(first)
    h.fwd.stop()
}
do {
    let h = try await ahead(dialTakes: 0, spareTime: 0.5)
    let first = identified(h.port, h.secret)
    check(waitUntil(2) { h.tunnel.dials == 4 } && waitUntil(3) { h.tunnel.ends == 3 }, "those nobody asks for are closed in a while")
    close(first)
    h.fwd.stop()
}
do {
    let h = try await ahead(dialTakes: 0)
    let first = identified(h.port, h.secret)
    _ = waitUntil(2) { h.tunnel.dials == 4 }
    usleep(100_000)
    h.wake.set(true)
    h.fwd.resetConnections()
    check(waitUntil(2) { h.fwd.parkedCount == 3 } && h.tunnel.ends == 0, "a reset takes them too, and their tunnel ends wait for the wake like any other")
    h.wake.set(false)
    check(waitUntil(2) { h.tunnel.ends == 3 }, "…until it is done")
    let moved = try await h.fwd.endpoint()
    let fresh = identified(moved.port, moved.secret)
    check(waitUntil(2) { h.tunnel.dials == 8 }, "…and the new port has its own")
    h.fwd.stop()
    check(waitUntil(2) { h.tunnel.ends == 8 }, "stop() lets go of them")
    close(first)
    close(fresh)
}
do {
    // The base closed them meanwhile (it was started again).
    let tunnel = Tunnel(), peers = OSAllocatedUnfairLock(initialState: [Int32]())
    var l = ForwarderLimits()
    l.spares = 3
    let fwd = LoopbackForwarder(remoteHost: "faro-mac", remotePort: 80, dial: { _, _ in
        guard tunnel.dials > 0, tunnel.dials < 4 else { return try tunnel.dial() }
        _ = try tunnel.dial()
        var fds: [Int32] = [0, 0]
        guard socketpair(AF_UNIX, SOCK_STREAM, 0, &fds) == 0 else { throw POSIXError(.EIO) }
        let peer = fds[1]
        peers.withLock { $0.append(peer) }
        return fds[0]
    }, limits: l)
    let ep = try await fwd.endpoint()
    let first = identified(ep.port, ep.secret)
    _ = waitUntil(2) { peers.withLock { $0.count } == 3 }
    usleep(100_000)
    peers.withLock { $0.forEach { close($0) } }
    check(await background { echoRoundTrip(port: ep.port, payload: head(ep.secret)) }, "one that the base closed meanwhile is given to nobody")
    close(first)
    fwd.stop()
}

// 10. stop() refuses new connections
echoFwd.stop()
check(waitUntil(3) { !canConnect(port) }, "stopped forwarder refuses connections")
do {
    _ = try await echoFwd.endpoint()
    check(false, "endpoint() after stop() fails")
} catch {
    check(true, "endpoint() after stop() fails")
}
greetFwd.stop()
refuseFwd.stop()
tightFwd.stop()
hbFwd.stop()

print(failures == 0 ? "ALL PASSED" : "\(failures) FAILED")
exit(failures == 0 ? 0 : 1)
