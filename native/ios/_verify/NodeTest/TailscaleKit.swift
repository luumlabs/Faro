// Test-only TailscaleKit surface. Nodes reach the two suspension points in the controller
// without opening a tailnet, loading credentials or contacting a control server.
import Foundation

public typealias TailscaleHandle = Int32
public typealias tailscale_conn = Int32
public let kDefaultControlURL = "https://control.invalid"
public protocol LogSink: Sendable { var logFileHandle: Int32? { get }; func log(_ message: String) }

public enum TailscaleError: Error {
    case badInterfaceHandle, listenerClosed, invalidTimeout, connectionClosed, readFailed, shortWrite
    case invalidProxyAddress, invalidControlURL
    case cannotFetchIps(String?), posixError(POSIXError, String?), unknownPosixError(Int32, String?), internalError(String?)
}

public struct Configuration {
    let hostname: String
    public init(hostName: String, path: String, authKey: String?, controlURL: String, ephemeral: Bool) {
        self.hostname = hostName
    }
}

public actor NodeBarrier {
    public static let shared = NodeBarrier()
    private var armed = Set<String>()
    private var blocked = [String: CheckedContinuation<Void, Never>]()
    private var observers = [String: CheckedContinuation<Void, Never>]()
    /// What every node's status says instead of its own, and the logins asked for by hand.
    public var status: String?
    public private(set) var logins = 0

    public func report(_ json: String?) { status = json }
    func askForLogin() { logins += 1 }

    public func hold(_ key: String) { armed.insert(key) }

    func isHeld(_ key: String) -> Bool { armed.contains(key) }

    func arrive(_ key: String) async {
        guard armed.contains(key) else { return }
        await withCheckedContinuation {
            blocked[key] = $0
            observers.removeValue(forKey: key)?.resume()
        }
    }

    public func waitForArrival(_ key: String) async {
        if blocked[key] == nil { await withCheckedContinuation { observers[key] = $0 } }
    }

    public func release(_ key: String) {
        armed.remove(key)
        blocked.removeValue(forKey: key)?.resume()
    }
}

public actor TailscaleNode {
    private let hostname: String
    public init(config: Configuration, logger: any LogSink) throws { self.hostname = config.hostname }

    public var tailscale: TailscaleHandle {
        get async {
            await NodeBarrier.shared.arrive("handle-" + hostname)
            return hostname == "first" ? 1 : 2
        }
    }

    public func close() async throws { await NodeBarrier.shared.arrive("close-" + hostname) }
    public func up() async throws { await NodeBarrier.shared.arrive("up-" + hostname) }
    public func statusJSON() async throws -> Data {
        if let status = await NodeBarrier.shared.status { return Data(status.utf8) }
        if await NodeBarrier.shared.isHeld("up-" + hostname) { return Data(#"{"BackendState":"Starting"}"#.utf8) }
        return Data(#"{"BackendState":"Running","TailscaleIPs":["192.0.2.1"]}"#.utf8)
    }
}

public struct LocalAPIClient: Sendable {
    public init(localNode: TailscaleNode, logger: (any LogSink)?) {}
    public func resetAuth() async throws {}
    public func startLoginInteractive() async throws { await NodeBarrier.shared.askForLogin() }
}

public func tailscale_errmsg(_ handle: Int32, _ buffer: UnsafeMutablePointer<CChar>, _ size: Int) -> Int32 { -1 }
