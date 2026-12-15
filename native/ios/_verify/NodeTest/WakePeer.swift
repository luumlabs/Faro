import Foundation
import Network
import os

/// A loopback HTTP peer used by the fake tailnet dialer. A held HEAD does not block independent streams.
final class WakePeer: Sendable {
    private struct State {
        var heads = 0
        var answeredHeads = 0
        var holdHeads = false
        var waiting: [NWConnection] = []
        var transfer: NWConnection?
        var connections = 0
        var streamEnds = 0
        var lateBytes = 0
    }

    private let state = OSAllocatedUnfairLock(initialState: State())
    private let queue = DispatchQueue(label: "faro.wake.verify")
    private let listener: NWListener

    init() throws {
        let params = NWParameters.tcp
        params.requiredInterfaceType = .loopback
        params.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: .any)
        listener = try NWListener(using: params)
    }

    func start() async throws -> UInt16 {
        try await withCheckedThrowingContinuation { continuation in
            listener.newConnectionHandler = { [self] connection in
                state.withLock { $0.connections += 1 }
                connection.start(queue: queue)
                read(connection)
            }
            listener.stateUpdateHandler = { [self] status in
                switch status {
                case .ready:
                    listener.stateUpdateHandler = nil
                    continuation.resume(returning: listener.port!.rawValue)
                case .failed(let error):
                    listener.stateUpdateHandler = nil
                    continuation.resume(throwing: error)
                default: break
                }
            }
            listener.start(queue: queue)
        }
    }

    var heads: Int { state.withLock { $0.heads } }
    var answeredHeads: Int { state.withLock { $0.answeredHeads } }
    var transferring: Bool { state.withLock { $0.transfer != nil } }
    /// Every dial that reached this peer through the node.
    var connections: Int { state.withLock { $0.connections } }
    /// Streams left open (a transfer) that the other side has ended, and the bytes it sent on them after its request.
    var streamEnds: Int { state.withLock { $0.streamEnds } }
    var lateBytes: Int { state.withLock { $0.lateBytes } }

    func holdHeads(_ hold: Bool) {
        let waiting = state.withLock { state -> [NWConnection] in
            state.holdHeads = hold
            guard !hold else { return [] }
            let waiting = state.waiting
            state.waiting.removeAll()
            return waiting
        }
        for socket in waiting { reply(socket, body: "", head: true) }
    }

    func completeTransfer() {
        let socket = state.withLock { state -> NWConnection? in
            defer { state.transfer = nil }
            return state.transfer
        }
        socket?.send(content: Data("3\r\nend\r\n0\r\n\r\n".utf8), completion: .contentProcessed { _ in socket?.cancel() })
    }

    func stop() {
        listener.cancel()
        holdHeads(false)
        completeTransfer()
    }

    private func reply(_ socket: NWConnection, body: String, head: Bool = false) {
        socket.send(content: Data("HTTP/1.1 200 OK\r\nContent-Length: \(body.utf8.count)\r\nConnection: close\r\n\r\n\(body)".utf8),
                    completion: .contentProcessed { [self] error in
            if head && error == nil { state.withLock { $0.answeredHeads += 1 } }
            socket.cancel()
        })
    }

    /// What the other side does with a stream this peer left open: more bytes, or its end. This peer's own
    /// cancel is neither.
    private func watch(_ socket: NWConnection) {
        socket.receive(minimumIncompleteLength: 1, maximumLength: 4096) { [self] bytes, _, ended, error in
            if let bytes, !bytes.isEmpty { state.withLock { $0.lateBytes += bytes.count } }
            if let error {
                if case .posix(.ECANCELED) = error { return }
                state.withLock { $0.streamEnds += 1 }
            } else if ended {
                state.withLock { $0.streamEnds += 1 }
            } else {
                watch(socket)
            }
        }
    }

    private func read(_ socket: NWConnection, received: String = "") {
        socket.receive(minimumIncompleteLength: 1, maximumLength: 4096) { [self] bytes, _, ended, error in
            let text = received + String(decoding: bytes ?? Data(), as: UTF8.self)
            guard text.contains("\r\n\r\n") else {
                if !ended && error == nil && text.utf8.count < 8192 { read(socket, received: text) }
                else { socket.cancel() }
                return
            }
            if text.hasPrefix("HEAD ") {
                let hold = state.withLock { state in
                    state.heads += 1
                    if state.holdHeads { state.waiting.append(socket) }
                    return state.holdHeads
                }
                if !hold { reply(socket, body: "", head: true) }
            } else if text.hasPrefix("GET /transfer?") {
                let first = "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n5\r\nbegin\r\n"
                socket.send(content: Data(first.utf8), completion: .contentProcessed { [self] error in
                    guard error == nil else { return }
                    state.withLock { $0.transfer = socket }
                    watch(socket)
                })
            } else {
                reply(socket, body: "alive")
            }
        }
    }
}
