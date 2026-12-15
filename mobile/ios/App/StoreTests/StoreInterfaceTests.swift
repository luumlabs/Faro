import FaroSecureCore
import Network
import UIKit
import WebKit
import XCTest
@testable import App

// A disposable base that observes WebSocket upgrades and accepts the scoped notification credential.
private final class TestBase {
    private let listener: NWListener
    private let queue = DispatchQueue(label: "faro.store.test-base")

    let socket = XCTestExpectation(description: "Paired client opened the normal chat connection")

    init() throws {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        listener = try NWListener(using: parameters)
    }

    func start() async throws -> UInt16 {
        listener.newConnectionHandler = { [queue, socket] connection in
            connection.start(queue: queue)
            connection.receive(minimumIncompleteLength: 1, maximumLength: 16384) { data, _, _, _ in
                let request = String(decoding: data ?? Data(), as: UTF8.self).lowercased()
                if request.contains("upgrade: websocket") { socket.fulfill() }
                let authorized = request.hasPrefix("post /api/notices/fetch ") && request.contains("authorization: bearer test-notices\r\n")
                let body = authorized ? #"{"ok":true}"# : "{}"
                let status = authorized ? "200 OK" : "404 Not Found"
                let reply = "HTTP/1.1 \(status)\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: \(body.utf8.count)\r\n\r\n\(body)"
                connection.send(content: Data(reply.utf8), completion: .contentProcessed { _ in connection.cancel() })
            }
        }
        return try await withCheckedThrowingContinuation { continuation in
            listener.stateUpdateHandler = { state in
                switch state {
                case .ready:
                    self.listener.stateUpdateHandler = nil
                    continuation.resume(returning: self.listener.port!.rawValue)
                case .failed(let error):
                    self.listener.stateUpdateHandler = nil
                    continuation.resume(throwing: error)
                default: break
                }
            }
            listener.start(queue: queue)
        }
    }

    func stop() { listener.cancel(); listener.newConnectionHandler = nil }
}

// Use the hosted app's data-protection Keychain. The macOS SwiftPM runner
// may lack the entitlement, so a skipped unit test there leaves this path untested.
final class KeychainTests: XCTestCase {
    func testReplacingAndDeletingOneItemPreservesItsNeighbor() throws {
        let service = "faro.secure.tests.\(UUID().uuidString)"
        let store = KeychainSecretStore()
        defer {
            try? store.delete(service: service, account: "first")
            try? store.delete(service: service, account: "second")
        }

        let original = Data([0, 1, 2])
        let replacement = Data([0, 255, 3, 4])
        try store.write(original, service: service, account: "first")
        try store.write(original, service: service, account: "second")
        XCTAssertEqual(try store.read(service: service, account: "first"), original)
        try store.write(replacement, service: service, account: "first")
        XCTAssertEqual(try store.read(service: service, account: "first"), replacement)
        try store.delete(service: service, account: "first")
        XCTAssertNil(try store.read(service: service, account: "first"))
        XCTAssertEqual(try store.read(service: service, account: "second"), original)
    }
}

final class LaunchScreenTests: XCTestCase {
    @MainActor func testCoastMatchesTheFirstWebFrame() throws {
        let scene = UIStoryboard(name: "LaunchScreen", bundle: .main)
        let controller = try XCTUnwrap(scene.instantiateInitialViewController())
        let view = try XCTUnwrap(controller.view)
        let coast = try XCTUnwrap(view.subviews.compactMap { $0 as? UIImageView }.first)
        let image = try XCTUnwrap(coast.image)
        XCTAssertEqual(image.size.width / image.size.height, 2.1, accuracy: 0.001)
        for size in [CGSize(width: 390, height: 844), CGSize(width: 844, height: 390),
                     CGSize(width: 768, height: 1024), CGSize(width: 320, height: 568)] {
            view.frame = CGRect(origin: .zero, size: size)
            view.setNeedsLayout()
            view.layoutIfNeeded()
            let width = min(size.width * 0.88, size.height * 0.84, 420)
            XCTAssertEqual(coast.frame.width, width, accuracy: 0.6)
            XCTAssertEqual(coast.frame.height, width / 2.1, accuracy: 0.6)
            XCTAssertEqual(coast.center.x, size.width / 2, accuracy: 0.6)
            XCTAssertEqual(coast.center.y, size.height / 2 - 20, accuracy: 0.6)
        }
        func frame(_ style: UIUserInterfaceStyle) throws -> Data {
            let traits = UITraitCollection(userInterfaceStyle: style)
            return try XCTUnwrap(UIImage(named: "LaunchMarkFaro", in: .main, compatibleWith: traits)?.pngData())
        }
        let day = try frame(.light)
        let night = try frame(.dark)
        XCTAssertFalse(day == night, "The ink must follow the appearance of the paper.")
    }
}

final class FreeAccessTests: XCTestCase {
    enum Failure: Error { case timeout }
    @MainActor func testNewInstallCanPairAndAnExpiredInstallationKeepsItsSessionAndNotices() async throws {
        #if !targetEnvironment(simulator)
        throw XCTSkip("Requires a disposable simulator.")
        #endif
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = try XCTUnwrap(scene.windows.first(where: { $0.isKeyWindow }))
        let controller = try XCTUnwrap(window.rootViewController as? FaroBridgeViewController)
        let web = try XCTUnwrap(controller.webView)
        XCTAssertTrue(["app-store", "github"].contains(Bundle.main.object(forInfoDictionaryKey: "FaroDistribution") as? String ?? ""))
        let items = SecureItems()
        let oldToken = try items.get("deviceToken")
        let oldPairing = try items.get("pairing")
        let oldSession = try items.get("pairedDevice.v1")
        try XCTSkipUnless(oldToken == nil && oldPairing == nil && oldSession == nil, "Requires a simulator without a paired base.")
        let base = try TestBase()
        let port = try await base.start()
        defer {
            base.stop()
            if let oldToken { try? items.set("deviceToken", oldToken) } else { try? items.remove("deviceToken") }
            if let oldPairing { try? items.set("pairing", oldPairing) } else { try? items.remove("pairing") }
            if let oldSession { try? items.set("pairedDevice.v1", oldSession) } else { try? items.remove("pairedDevice.v1") }
        }
        // A dedicated simulator profile preserves the person's own base in the Keychain.
        let readyDeadline = ContinuousClock.now + .seconds(10)
        while web.url == nil || web.isLoading {
            guard ContinuousClock.now < readyDeadline else { throw Failure.timeout }
            try await Task.sleep(for: .milliseconds(50))
        }
        let cutoff = "store-access-until"
        let legacyRecord = "faro.store.expired.12345"
        let savedCutoff = FaroNoticeKeychain.read(cutoff)
        let savedRecord = UserDefaults.standard.object(forKey: legacyRecord)
        defer {
            if let savedCutoff { FaroNoticeKeychain.write(savedCutoff, cutoff) } else { FaroNoticeKeychain.delete(cutoff) }
            if let savedRecord { UserDefaults.standard.set(savedRecord, forKey: legacyRecord) }
            else { UserDefaults.standard.removeObject(forKey: legacyRecord) }
        }
        let oldLocal = try await web.evaluateJavaScript("localStorage.getItem('faro.pairing')") as? String
        func setLocal(_ value: String?) async throws {
            _ = try await web.callAsyncJavaScript(
                "if (value === null) localStorage.removeItem('faro.pairing'); else localStorage.setItem('faro.pairing', value);",
                arguments: ["value": value as Any? ?? NSNull()], in: nil, contentWorld: .page)
        }
        func waitForPage(_ condition: String) async throws {
            let deadline = ContinuousClock.now + .seconds(12)
            while ContinuousClock.now < deadline {
                if (try? await web.evaluateJavaScript(condition)) as? Bool == true { return }
                try await Task.sleep(for: .milliseconds(70))
            }
            let page = try? await web.evaluateJavaScript("document.body.innerText.slice(0, 500)")
            XCTFail("Page did not satisfy \(condition). \(page ?? "")")
            throw Failure.timeout
        }

        do {
            try items.remove("pairing")
            try items.remove("deviceToken")
            try items.remove("pairedDevice.v1")
            try await setLocal(nil)
            web.reload()
            try await waitForPage("Boolean(document.querySelector('.wl-setup'))")
            // Verify the order of the actual WKUserScripts shipped in the app. Both
            // configuration reads must have completed without a synchronous UI dialog.
            let flags = try await web.evaluateJavaScript("performance.getEntriesByName('faro.bridge.config', 'mark').length") as? Int
            XCTAssertEqual(flags, 2)
            let plugin = try await web.evaluateJavaScript("Capacitor.isPluginAvailable('FaroStore')") as? Bool
            XCTAssertEqual(plugin, false)

            // Upgrade a pre-Keychain pairing whose old seven-day access already ended eight days ago.
            let pairing = #"{"mode":"direct","host":"","port":0,"url":"http://127.0.0.1:\#(port)","name":"Faro"}"#
            let oldDate = Date().addingTimeInterval(-8 * 24 * 60 * 60).timeIntervalSince1970
            XCTAssertTrue(FaroNoticeKeychain.write(Data(String(oldDate).utf8), cutoff))
            UserDefaults.standard.set(true, forKey: legacyRecord)
            try items.set("deviceToken", "test-faro-store")
            try await setLocal(pairing)
            _ = try await web.evaluateJavaScript("localStorage.setItem('faro.draft.free-fixture', 'saved draft')")
            web.reload()
            await fulfillment(of: [base.socket], timeout: 20)
            XCTAssertTrue(try items.hasDeviceSession())
            XCTAssertNotNil(try items.get("pairedDevice.v1"))
            XCTAssertNil(try items.get("deviceToken"))
            let draft = try await web.evaluateJavaScript("localStorage.getItem('faro.draft.free-fixture')") as? String
            XCTAssertEqual(draft, "saved draft")

            let config = FaroNoticeConfig(mode: "direct", host: "127.0.0.1", port: Int(port), fetchToken: "test-notices")
            let result = try await FaroMac.post("/api/notices/fetch", body: [:], config: config, timeout: 5)
            XCTAssertEqual(try JSONSerialization.jsonObject(with: result) as? [String: Bool], ["ok": true])
            _ = try await web.evaluateJavaScript("localStorage.removeItem('faro.draft.free-fixture')")
            try await setLocal(oldLocal)
        } catch {
            try? await setLocal(oldLocal)
            throw error
        }
    }
}
