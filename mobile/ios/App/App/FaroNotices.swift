// FaroNotices.swift — Faro's notices on the lock screen while the app is closed.
//
// Without push (a free Apple team), iOS suspends Faro a few seconds after she leaves it and nothing reaches it. So:
//   - a background refresh (BGAppRefreshTask): when iOS lets it run (iOS decides: often hours apart, more often the
//     more she uses Faro; never after she swipes Faro away, nor in Low Power Mode or with Background App Refresh
//     off), it starts the embedded Tailscale node, asks the Mac what it may put on the lock screen
//     (POST /api/push/fetch), posts it exactly as the web view would (same identifiers, buttons and taps), removes
//     what was read elsewhere, sets the badge, keeps the reminders and the morning stand-in scheduled, and sleeps;
//   - a question's buttons answer from the lock screen here, natively, even with the app not running;
//   - with a paid account (FaroPush = YES): APNs. The token goes to the Mac, the extension (FaroNoticesService)
//     opens each sealed notice, and silent pushes take read ones off the lock screen.
// The Mac records what each device showed (server/src/services/push.ts), so no path repeats another. A push Apple
// took is only provisional there: the extension records each notice it really showed (shared Keychain), and the app
// and every background refresh confirm those to the Mac, which offers one never confirmed again after a while.
//
// Credentials: the background refresh cannot read the device token (Keychain, only while unlocked); it has its own
// narrow token, which can only fetch this phone's lock-screen notices and answer a question.

import BackgroundTasks
import Capacitor
import FaroTailscalePlugin
import Foundation
import os
import UIKit
import UserNotifications

private let log = Logger(subsystem: "faro.notices", category: "background")

// MARK: notice registration begin
/// How this iPhone reaches the Mac for notices, and its narrow token (Keychain, readable after the first unlock).
struct FaroNoticeConfig: Codable {
    var mode: String
    var host: String
    var port: Int
    var url: String?
    var fetchToken: String
    var hostname: String?

    static let account = "config"
    static let keyAccount = "key"

    // A registration rotates both credentials. A previous request can finish, even with a 401,
    // while a new registration is already installed. Keep the revision in this process only.
    private static let serial = OSAllocatedUnfairLock(initialState: UInt64(0))
    private enum CodingKeys: String, CodingKey { case mode, host, port, url, fetchToken, hostname }
    var revision = FaroNoticeConfig.serial.withLock { $0 }
    var isCurrent: Bool { Self.serial.withLock { $0 == revision } }

    static func load() -> FaroNoticeConfig? {
        let (bytes, revision) = serial.withLock { (FaroNoticeKeychain.read(account), $0) }
        guard let bytes, var config = try? JSONDecoder().decode(Self.self, from: bytes) else { return nil }
        config.revision = revision
        return config
    }

    func save(key: Data) -> Bool {
        guard key.count == 32, let data = try? JSONEncoder().encode(self) else { return false }
        return Self.serial.withLock { current in
            guard current == revision else { return false }
            guard FaroNoticeKeychain.write(data, Self.account) else { return false }
            current &+= 1
            guard FaroNoticeKeychain.write(key, Self.keyAccount) else {
                // A new fetch token must never be paired with the previous Mac's notice key.
                FaroNoticeKeychain.delete(Self.account)
                FaroNoticeKeychain.delete(Self.keyAccount)
                return false
            }
            return true
        }
    }

    @discardableResult
    static func clear(ifCurrent config: Self? = nil) -> Bool {
        serial.withLock { current in
            if let config, config.revision != current { return false }
            current &+= 1
            FaroNoticeKeychain.delete(account)
            FaroNoticeKeychain.delete(keyAccount)
            return true
        }
    }
}
// MARK: notice registration end

/// What the background refresh did last (Ajustes shows it: how often iOS really lets it run).
struct FaroBackgroundStats: Codable {
    var runs: Int = 0
    var lastAt: Date?
    var lastMs: Int?
    var lastPosted: Int?
    var lastError: String?
    var lastOkAt: Date?

    static let key = "faro.notices.background"
    static func load() -> FaroBackgroundStats {
        guard let d = UserDefaults.standard.data(forKey: key), var s = try? JSONDecoder().decode(FaroBackgroundStats.self, from: d) else { return FaroBackgroundStats() }
        // Older builds persisted raw network diagnostics, which may include the private loopback URL.
        if let error = s.lastError, error.contains("://") || error.contains("_ft=") {
            s.lastError = nil
            s.save()
        }
        return s
    }
    func save() {
        if let d = try? JSONEncoder().encode(self) { UserDefaults.standard.set(d, forKey: Self.key) }
    }
}

enum FaroNoticeError: Error {
    case notConfigured, unauthorized, http(Int)
}

// Only stable codes are safe to log. A URL-loading error can include the tunnel secret and the request URL.
private func noticeFailure(_ error: Error) -> String {
    if case FaroNoticeError.http(let status) = error { return "HTTP \(status)" }
    if let urlError = error as? URLError { return "network \(urlError.code.rawValue)" }
    if error is DecodingError { return "invalid response" }
    return "notification \((error as NSError).code)"
}

/// A redirect is not a new origin for lock-screen answers, identifiers or credentials.
private final class NoticeOrigin: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

/// Talking to the Mac with the narrow token: through the tailnet forwarder (or a direct URL in development).
enum FaroMac {
    static func post(_ path: String, body: [String: Any], config: FaroNoticeConfig, timeout: TimeInterval) async throws -> Data {
        let deadline = ProcessInfo.processInfo.systemUptime + timeout
        guard config.isCurrent else { throw FaroNoticeError.notConfigured }
        var url: URL
        if config.mode == "tailscale" {
            let ep = try await FaroTailnet.endpoint(hostname: config.hostname ?? "faro-iphone", host: config.host, port: UInt16(clamping: config.port), timeout: max(5, timeout - 6))
            guard let u = URL(string: "http://127.0.0.1:\(ep.port)\(path)?_ft=\(ep.secret.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "")") else { throw FaroNoticeError.notConfigured }
            url = u
        } else {
            guard let u = URL(string: (config.url ?? "http://\(config.host):\(config.port)") + path) else { throw FaroNoticeError.notConfigured }
            url = u
        }
        try Task.checkCancellation()
        guard config.isCurrent else { throw FaroNoticeError.notConfigured }
        let remaining = deadline - ProcessInfo.processInfo.systemUptime
        guard remaining > 0 else { throw URLError(.timedOut) }
        var req = URLRequest(url: url, timeoutInterval: min(8, remaining))
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "content-type")
        req.setValue("Bearer \(config.fetchToken)", forHTTPHeaderField: "authorization")
        req.httpBody = try JSONSerialization.data(withJSONObject: body)
        let transport = URLSessionConfiguration.ephemeral
        transport.timeoutIntervalForResource = remaining
        transport.httpShouldSetCookies = false
        let session = URLSession(configuration: transport, delegate: NoticeOrigin(), delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }
        let (data, response) = try await session.data(for: req)
        try Task.checkCancellation()
        guard config.isCurrent else { throw FaroNoticeError.notConfigured }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if status == 401 { throw FaroNoticeError.unauthorized }
        guard (200..<300).contains(status) else { throw FaroNoticeError.http(status) }
        return data
    }
}

/// Puts what the Mac sent on the lock screen, the way the web view would.
enum FaroLockScreen {
    static func forgetPairing() {
        FaroNoticeConfig.clear()
        FaroShown.forget()
        FaroHandled.shared.forget()
        UserDefaults.standard.removeObject(forKey: FaroBackgroundStats.key)
        BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: FaroBackground.taskId)
        // All notices scheduled by this app belong to its single paired base.
        // Removing them directly also works when the system delays a pending-requests query.
        let center = UNUserNotificationCenter.current()
        center.removeAllPendingNotificationRequests()
        center.removeAllDeliveredNotifications()
    }

    static func post(_ items: [FaroLockItem], config: FaroNoticeConfig) async -> Int {
        let center = UNUserNotificationCenter.current()
        var posted = 0
        // What the Mac offers again (a push Apple took that this phone never showed) may in fact have been shown, and
        // dismissed: what the extension or this app recorded as shown, or the lock screen still holds, is not posted.
        let ledger = FaroShown.all()
        let delivered = await center.deliveredNotifications()
        let onScreen = Set(delivered.compactMap { FaroNotice.noticeId(of: $0.request) })
        let identifiers = Set(delivered.map(\.request.identifier))
        // A generic «Nuevo aviso» the extension could not open (a locked phone, a rotated key) stands for a notice the
        // Mac offers again: it is replaced by the real one, not left beside it.
        let sealed = FaroNotice.sealedNotices(delivered.map(\.request), key: FaroNoticeKeychain.read("key"))
        for item in items {
            guard config.isCurrent, !Task.isCancelled else { return posted }
            let generic = sealed.filter { $0.value == item.id }.map(\.key)
            if !generic.isEmpty { center.removeDeliveredNotifications(withIdentifiers: generic) }
            if FaroNotice.alreadyShown(item.id, ledger: ledger, delivered: onScreen, identifiers: identifiers) { continue }
            if let ask = item.ask {
                await FaroNotice.register(ask)
                guard config.isCurrent, !Task.isCancelled else { return posted }
            }
            let content = UNMutableNotificationContent()
            FaroNotice.fill(content, with: item)
            let request = UNNotificationRequest(identifier: String(FaroNotice.numericId(item.id)), content: content, trigger: nil)
            do {
                try await center.add(request)
                guard config.isCurrent else { return posted }
                posted += 1
                FaroShown.record([item.id], account: FaroShown.appAccount)
            } catch {
                log.error("post: \(noticeFailure(error), privacy: .public)")
            }
            // The real brief or digest arrived: its stand-in for today is not needed.
            if item.kind == "brief" || item.kind == "digest" { await dropTodaysStandIn(config) }
        }
        return posted
    }

    /// An instant as the base writes it.
    private static func instant(_ text: String) -> Date? {
        let iso = ISO8601DateFormatter()
        iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return iso.date(from: text)
    }

    private static func scheduled(_ r: UNNotificationRequest) -> [String: Any]? {
        guard let extra = r.content.userInfo["cap_extra"] as? [String: Any], let faro = extra["faro"] as? [String: Any], faro["scheduled"] != nil else { return nil }
        return faro
    }

    static func dropTodaysStandIn(_ config: FaroNoticeConfig) async {
        let center = UNUserNotificationCenter.current()
        let pending = await center.pendingNotificationRequests().filter { r in
            guard let faro = scheduled(r), faro["scheduled"] as? String == "brief" else { return false }
            return (faro["at"] as? String).flatMap(instant).map(Calendar.current.isDateInToday) == true
        }
        guard config.isCurrent, !Task.isCancelled else { return }
        center.removePendingNotificationRequests(withIdentifiers: pending.map(\.identifier))
    }

    /// Keeps the phone's own schedule equal to the Mac's list (the web view's syncSchedule, natively).
    static func schedule(_ upcoming: [FetchAnswer.Upcoming], config: FaroNoticeConfig? = nil) async {
        let center = UNUserNotificationCenter.current()
        var want: [String: (FetchAnswer.Upcoming, Date)] = [:]
        for u in upcoming {
            guard let at = instant(u.at), at > Date() else { continue }
            want[String(FaroNotice.numericId("sched:\(u.key)"))] = (u, at)
        }
        let pending = await center.pendingNotificationRequests()
        guard config?.isCurrent != false, !Task.isCancelled else { return }
        let stale = pending.filter { scheduled($0) != nil && want[$0.identifier] == nil }.map(\.identifier)
        if !stale.isEmpty { center.removePendingNotificationRequests(withIdentifiers: stale) }
        let byID = Dictionary(uniqueKeysWithValues: pending.map { ($0.identifier, $0) })
        for (id, (u, at)) in want {
            guard config?.isCurrent != false, !Task.isCancelled else { return }
            let target = u.target.mapValues { $0.any }
            let metadata: [String: Any] = ["target": target, "scheduled": u.kind, "at": u.at]
            if let existing = byID[id] {
                guard let previous = scheduled(existing) else { continue }
                if existing.content.title == u.title, existing.content.body == u.body,
                   NSDictionary(dictionary: previous).isEqual(to: metadata) { continue }
            }
            let content = UNMutableNotificationContent()
            content.title = u.title
            content.body = u.body
            content.sound = .default
            content.threadIdentifier = "faro"
            content.userInfo = ["cap_extra": ["faro": metadata]]
            // An instant, not a wall-clock time: after a change of time zone it still rings when the Mac meant it to.
            let trigger = UNTimeIntervalNotificationTrigger(timeInterval: max(1, at.timeIntervalSinceNow), repeats: false)
            try? await center.add(UNNotificationRequest(identifier: id, content: content, trigger: trigger))
        }
    }

    /// The whole answer of one refresh.
    fileprivate static func apply(_ a: FetchAnswer, config: FaroNoticeConfig) async -> Int {
        let posted = await post(a.notices, config: config)
        guard config.isCurrent, !Task.isCancelled else { return posted }
        await FaroNotice.clear(a.clear)
        guard config.isCurrent, !Task.isCancelled else { return posted }
        try? await UNUserNotificationCenter.current().setBadgeCount(max(0, min(a.badge, 999)))
        if let upcoming = a.upcoming { await schedule(upcoming, config: config) }
        return posted
    }
}

/// The background refresh: BGAppRefreshTask, best effort, within the ~30 s iOS gives it.
final class FaroBackground {
    static let shared = FaroBackground()
    static var permittedIds: [String] {
        (Bundle.main.object(forInfoDictionaryKey: "BGTaskSchedulerPermittedIdentifiers") as? [String])?
            .filter { !$0.isEmpty && !$0.contains("$(") } ?? []
    }
    static var taskId: String {
        let preferred = (Bundle.main.bundleIdentifier ?? "com.faro.mobile") + ".refresh"
        let permitted = permittedIds
        if permitted.contains(preferred) { return preferred }
        // Re-signing tools (Sideloadly / AltStore) rewrite CFBundleIdentifier without rewriting
        // BGTaskSchedulerPermittedIdentifiers; registering an unlisted id throws at launch.
        return permitted.first ?? preferred
    }
    /// Asked of iOS each time; it may wait much longer.
    static let every: TimeInterval = 15 * 60

    /// Before launch ends (BGTaskScheduler's rule).
    func register() {
        let id = Self.taskId
        guard Self.permittedIds.isEmpty || Self.permittedIds.contains(id) else { return }
        BGTaskScheduler.shared.register(forTaskWithIdentifier: id, using: nil) { task in
            guard let task = task as? BGAppRefreshTask else { return task.setTaskCompleted(success: false) }
            self.handle(task)
        }
    }

    /// Asks iOS for the next refresh (only while this phone is set up for it).
    func schedule() {
        guard FaroNoticeConfig.load() != nil else { return }
        let request = BGAppRefreshTaskRequest(identifier: Self.taskId)
        request.earliestBeginDate = Date(timeIntervalSinceNow: Self.every)
        do {
            try BGTaskScheduler.shared.submit(request)
        } catch {
            log.error("schedule: \(noticeFailure(error), privacy: .public)")
        }
    }

    private func handle(_ task: BGAppRefreshTask) {
        schedule()
        let work = Task { await self.run(budget: 25) }
        // Completed once: when the work ends, or when iOS takes its time back first. The work cannot always stop at
        // once, and a task not completed by its deadline may get the app ended and fewer refreshes granted later.
        let once = OSAllocatedUnfairLock(initialState: false)
        let complete = { (ok: Bool) in
            if once.withLock({ (done: inout Bool) -> Bool in
                defer { done = true }
                return !done
            }) { task.setTaskCompleted(success: ok) }
        }
        task.expirationHandler = {
            work.cancel()
            complete(false)
        }
        Task {
            let ok = await work.value
            complete(ok)
        }
    }

    /// One refresh. Also used by «Comprobar ahora» in the app. Returns whether it reached the Mac.
    @discardableResult
    func run(budget: TimeInterval, counted: Bool = true) async -> Bool {
        guard let config = FaroNoticeConfig.load() else { return true }
        let start = Date()
        var stats = FaroBackgroundStats.load()
        if counted {
            stats.runs += 1
            stats.lastAt = start
        }
        defer {
            if config.isCurrent {
                stats.lastMs = Int(Date().timeIntervalSince(start) * 1000)
                stats.save()
            }
        }
        do {
            // What this phone really showed (the extension's record and its lock screen) goes with the request: the Mac
            // counts a push as shown only once told so, and offers one it never heard about again after a while.
            let data = try await FaroMac.post("/api/push/fetch", body: ["claim": true, "confirm": await FaroNotice.shownIds()], config: config, timeout: budget)
            let answer = try JSONDecoder().decode(FetchAnswer.self, from: data)
            let posted = await FaroLockScreen.apply(answer, config: config)
            guard config.isCurrent, !Task.isCancelled else { return false }
            stats.lastPosted = posted
            stats.lastError = nil
            stats.lastOkAt = Date()
            log.info("refresh: \(posted) posted in \(Int(Date().timeIntervalSince(start) * 1000)) ms")
            return true
        } catch FaroNoticeError.unauthorized {
            // This phone was removed from the Mac (or set up again): stop asking until the app sets it up again.
            if FaroNoticeConfig.clear(ifCurrent: config) { log.error("refresh: unauthorized") }
            return true
        } catch {
            stats.lastError = noticeFailure(error)
            log.error("refresh: \(noticeFailure(error), privacy: .public)")
            return false
        }
    }
}

/// A question answered from its lock-screen buttons, here, without the web view (which may not even exist).
enum FaroLockAnswer {
    /// Whether this response is a question's button that the app answers natively.
    static func choice(_ response: UNNotificationResponse) -> (askId: String, body: [String: Any])? {
        FaroLockChoice.choice(action: response.actionIdentifier, userInfo: response.notification.request.content.userInfo, userText: (response as? UNTextInputNotificationResponse)?.userText)
    }

    static func send(_ response: UNNotificationResponse, done: @escaping () -> Void) -> Bool {
        guard let config = FaroNoticeConfig.load(), let c = choice(response) else { return false }
        let app = UIApplication.shared
        let request = response.notification.request
        // Settled once: by the answer (gone, or failed), or by iOS taking the background time back first. Then she
        // is told now that it did not go and the tap is completed, and the send is cancelled: never a notice, nor an
        // answer, at whatever later time Faro next runs.
        let once = OSAllocatedUnfairLock(initialState: false)
        let first: @Sendable () -> Bool = {
            once.withLock { (settled: inout Bool) -> Bool in
                defer { settled = true }
                return !settled
            }
        }
        var work: Task<Void, Never>?
        var bg: UIBackgroundTaskIdentifier = .invalid
        bg = app.beginBackgroundTask(withName: "faro.answer") {
            work?.cancel()
            if first() {
                if config.isCurrent { UNUserNotificationCenter.current().add(notSent(c.askId, request)) { _ in } }
                done()
            }
            app.endBackgroundTask(bg)
            bg = .invalid
        }
        work = Task { @MainActor in
            var sent = false
            var gone = false
            var unauthorized = false
            do {
                _ = try await FaroMac.post("/api/push/answer", body: c.body, config: config, timeout: 25)
                sent = true
            } catch FaroNoticeError.http(let status) where FaroLockChoice.isQuestionGone(status: status) {
                gone = true
            } catch FaroNoticeError.unauthorized {
                // The Mac removed this phone: its narrow credentials are dead (FaroBackground.run does the same).
                unauthorized = true
            } catch {
                log.error("answer: \(noticeFailure(error), privacy: .public)")
            }
            guard first() else { return }
            defer {
                done()
                if bg != .invalid { app.endBackgroundTask(bg) }
            }
            guard config.isCurrent else { return }
            if sent {
                UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: [request.identifier])
            } else if gone {
                // Nothing is left to answer: the old notification goes, and she reads that, not that it failed.
                UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: [request.identifier])
                try? await UNUserNotificationCenter.current().add(noLongerOpen(c.askId, request))
            } else {
                try? await UNUserNotificationCenter.current().add(notSent(c.askId, request))
            }
            if unauthorized && FaroNoticeConfig.clear(ifCurrent: config) { log.error("answer: unauthorized") }
        }
        return true
    }

    /// She reads that the question was already closed (the same words as the web view's avisos.yaNoEstaAbierta).
    private static func noLongerOpen(_ askId: String, _ request: UNNotificationRequest) -> UNNotificationRequest {
        let content = UNMutableNotificationContent()
        content.title = NSLocalizedString("Esa pregunta ya no está abierta", comment: "A notice's reply came too late: the question is closed")
        content.body = NSLocalizedString("Ábrela en Faro para ver en qué quedó.", comment: "Where to see what happened")
        content.threadIdentifier = "faro"
        content.userInfo = request.content.userInfo
        return UNNotificationRequest(identifier: "answer-\(askId)", content: content, trigger: nil)
    }

    /// She reads that her answer did not go, and where to answer instead (the notification she tapped is gone).
    private static func notSent(_ askId: String, _ request: UNNotificationRequest) -> UNNotificationRequest {
        let content = UNMutableNotificationContent()
        content.title = NSLocalizedString("No pude enviar tu respuesta", comment: "A notice's reply could not be sent")
        content.body = NSLocalizedString("Abre Faro para responder.", comment: "Where to answer instead")
        content.threadIdentifier = "faro"
        content.userInfo = request.content.userInfo
        return UNNotificationRequest(identifier: "answer-\(askId)", content: content, trigger: nil)
    }
}

/// Faro's notification delegate for the app's whole life: a question's buttons are answered natively; a pushed
/// notice's tap goes to the web view through FaroNotices; everything else to Capacitor's router (held until the
/// bridge exists, so a tap that launched Faro still opens the right screen).
final class FaroNotificationDelegate: NSObject, UNUserNotificationCenterDelegate {
    static let shared = FaroNotificationDelegate()
    private weak var router: NotificationRouter?
    private var held: [(response: UNNotificationResponse, done: () -> Void)] = []
    weak var plugin: FaroNoticesPlugin?

    /// The bridge is up: Capacitor's router gets what waited, and this stays the delegate in front of it.
    func attach(router: NotificationRouter?) {
        self.router = router
        UNUserNotificationCenter.current().delegate = self
        let waiting = held
        held = []
        for h in waiting { userNotificationCenter(UNUserNotificationCenter.current(), didReceive: h.response, withCompletionHandler: h.done) }
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter,
                                willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        // In front, the app shows its own banner (the live notice arrives over its socket)... when it has the notice. With
        // its socket down it never will, and hiding the push would lose the notice: it is shown then.
        if notification.request.trigger is UNPushNotificationTrigger {
            guard let id = FaroNotice.noticeId(of: notification.request) else { return completionHandler([]) }
            Task {
                let said = await FaroHandled.shared.says(id, timeout: 1.5) { UIApplication.shared.applicationState == .active }
                completionHandler(said ? [] : [.banner, .list, .sound])
            }
            return
        }
        if let router { return router.userNotificationCenter(center, willPresent: notification, withCompletionHandler: completionHandler) }
        completionHandler([])
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter,
                                didReceive response: UNNotificationResponse,
                                withCompletionHandler completionHandler: @escaping () -> Void) {
        // Capacitor and UIApplication handle these on the main thread. Keep the waiting queue there too.
        if !Thread.isMainThread {
            DispatchQueue.main.async {
                self.userNotificationCenter(center, didReceive: response, withCompletionHandler: completionHandler)
            }
            return
        }
        if FaroLockAnswer.send(response, done: completionHandler) { return }
        if response.notification.request.trigger is UNPushNotificationTrigger {
            // Capacitor would hand a pushed notice to a push plugin Faro does not use: the web view hears it here.
            if let plugin, plugin.deliver(response) { return completionHandler() }
            held.append((response, completionHandler))
            return
        }
        if let router { return router.userNotificationCenter(center, didReceive: response, withCompletionHandler: completionHandler) }
        held.append((response, completionHandler))
    }

    func forgetPending() {
        let waiting = held
        held = []
        for h in waiting { h.done() }
    }

    /// The web view listens for pushed taps now: what waited goes to it.
    func flushPushed() {
        guard let plugin else { return }
        let waiting = held.filter { $0.response.notification.request.trigger is UNPushNotificationTrigger }
        held.removeAll { $0.response.notification.request.trigger is UNPushNotificationTrigger }
        for h in waiting {
            _ = plugin.deliver(h.response)
            h.done()
        }
    }
}

// MARK: aps-environment begin (mobile/scripts/test-aps-environment.sh compiles and runs this block on its own)
/// Which APNs host the device token is for. Info.plist's FaroApsEnvironment is set when building, but an archive exported
/// for TestFlight or the App Store is signed again with a distribution profile that makes aps-environment «production»
/// without touching Info.plist: a build-time string would then say «development» for a production token, and the Mac
/// would send it to the sandbox, get BadDeviceToken and forget it. The signing profile is what tells:
/// - no embedded.mobileprovision (App Store, TestFlight): production;
/// - one embedded (development, ad hoc, enterprise): its aps-environment entitlement;
/// - the simulator, or a profile that cannot be read: the build setting.
enum ApsEnvironment {
    static var isSimulator: Bool {
        #if targetEnvironment(simulator)
        return true
        #else
        return false
        #endif
    }

    static func resolve(profile: Data?, simulator: Bool, built: String?) -> String {
        let fromBuild = built == "production" ? "production" : "development"
        if simulator { return fromBuild }
        guard let profile else { return "production" }
        guard let value = entitlement(in: profile) else { return fromBuild }
        return value == "production" ? "production" : "development"
    }

    /// aps-environment from an embedded.mobileprovision: a CMS envelope around an XML property list.
    static func entitlement(in profile: Data) -> String? {
        guard let open = profile.range(of: Data("<?xml".utf8)),
              let close = profile.range(of: Data("</plist>".utf8), options: [], in: open.lowerBound..<profile.endIndex) else { return nil }
        let xml = profile.subdata(in: open.lowerBound..<close.upperBound)
        guard let plist = try? PropertyListSerialization.propertyList(from: xml, options: [], format: nil) as? [String: Any],
              let entitlements = plist["Entitlements"] as? [String: Any] else { return nil }
        return entitlements["aps-environment"] as? String
    }
}
// MARK: aps-environment end

/// Push (paid account only; FaroPush = YES in the build): the device token, and silent pushes that clear.
enum FaroPush {
    static var available: Bool { (Bundle.main.object(forInfoDictionaryKey: "FaroPush") as? String) == "YES" }
    /// The APNs environment this install's token belongs to, from what the binary was signed with (see ApsEnvironment).
    static var environment: String {
        ApsEnvironment.resolve(
            profile: Bundle.main.path(forResource: "embedded", ofType: "mobileprovision").flatMap { FileManager.default.contents(atPath: $0) },
            simulator: ApsEnvironment.isSimulator,
            built: Bundle.main.object(forInfoDictionaryKey: "FaroApsEnvironment") as? String)
    }
    static let tokenKey = "faro.notices.apnsToken"
    static var token: String? { UserDefaults.standard.string(forKey: tokenKey) }
    static let waiting = FaroPushRegistration()

    static func register(_ done: @escaping (Result<String, Error>) -> Void) {
        guard available else { return done(.failure(FaroNoticeError.notConfigured)) }
        let id = waiting.add(done)
        DispatchQueue.main.asyncAfter(deadline: .now() + 10) { waiting.timeout(id) }
        DispatchQueue.main.async { UIApplication.shared.registerForRemoteNotifications() }
    }

    static func registered(_ token: Data) {
        let hex = token.map { String(format: "%02x", $0) }.joined()
        UserDefaults.standard.set(hex, forKey: tokenKey)
        waiting.finish(.success(hex))
    }

    static func failed(_ error: Error) {
        waiting.finish(.failure(error))
    }

    /// A silent push: what was read elsewhere leaves the lock screen, and the badge follows.
    static func background(_ userInfo: [AnyHashable: Any]) async -> Bool {
        guard let sealed = userInfo["f"] as? String, let key = FaroNoticeKeychain.read(FaroNoticeConfig.keyAccount),
              let data = try? FaroNotice.open(sealed, key: key),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return false }
        if let clear = obj["clear"] as? [String] { await FaroNotice.clear(clear) }
        if let badge = obj["badge"] as? Int { try? await UNUserNotificationCenter.current().setBadgeCount(max(0, min(badge, 999))) }
        return true
    }
}

/// `FaroNotices` for the web view (ui/src/api/notifications.ts).
@objc(FaroNoticesPlugin)
public class FaroNoticesPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "FaroNoticesPlugin"
    public let jsName = "FaroNotices"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "configure", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "forget", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "registerPush", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "registerCategories", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clear", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "checkNow", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "listening", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "shown", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "handled", returnType: CAPPluginReturnPromise),
    ]

    public override func load() {
        FaroNotificationDelegate.shared.plugin = self
    }

    /// A pushed notice's tap or button, in the shape of the local-notifications plugin's event.
    func deliver(_ response: UNNotificationResponse) -> Bool {
        guard hasListeners("action") else { return false }
        let info = response.notification.request.content.userInfo
        var data: [String: Any] = [
            "actionId": response.actionIdentifier == UNNotificationDefaultActionIdentifier ? "tap" : response.actionIdentifier == UNNotificationDismissActionIdentifier ? "dismiss" : response.actionIdentifier,
            "notification": ["extra": info["cap_extra"] ?? [:]],
        ]
        let extra = info["cap_extra"] as? [String: Any]
        let faro = extra?["faro"] as? [String: Any]
        if faro?["replyPolicy"] as? String != "choice_only", let text = (response as? UNTextInputNotificationResponse)?.userText { data["inputValue"] = text }
        notifyListeners("action", data: data)
        return true
    }

    @objc func listening(_ call: CAPPluginCall) {
        call.resolve()
        DispatchQueue.main.async { FaroNotificationDelegate.shared.flushPushed() }
    }

    @objc func status(_ call: CAPPluginCall) {
        Task { await answerStatus(call) }
    }

    private func answerStatus(_ call: CAPPluginCall) async {
        let config = FaroNoticeConfig.load()
        let stats = FaroBackgroundStats.load()
        let iso = ISO8601DateFormatter()
        var background: [String: Any] = ["runs": stats.runs]
        if let d = stats.lastAt { background["lastAt"] = iso.string(from: d) }
        if let d = stats.lastOkAt { background["lastOkAt"] = iso.string(from: d) }
        if let v = stats.lastMs { background["lastMs"] = v }
        if let v = stats.lastPosted { background["lastPosted"] = v }
        if let v = stats.lastError { background["lastError"] = v }
        let refresh: String
        // UIKit is only asked on the main thread, and a plugin's call comes on Capacitor's own.
        switch await MainActor.run(body: { UIApplication.shared.backgroundRefreshStatus }) {
        case .available: refresh = "available"
        case .denied: refresh = "denied"
        case .restricted: refresh = "restricted"
        @unknown default: refresh = "unknown"
        }
        var r: [String: Any] = [
            "configured": config != nil,
            "pushAvailable": FaroPush.available,
            "environment": FaroPush.environment,
            "topic": Bundle.main.bundleIdentifier ?? "",
            "backgroundRefresh": refresh,
            "lowPower": ProcessInfo.processInfo.isLowPowerModeEnabled,
            "background": background,
        ]
        if let config { r["host"] = config.host }
        if let t = FaroPush.token { r["apnsToken"] = t }
        call.resolve(r)
    }

    /// Set up by the web view after the Mac registered this phone: where the Mac is, the narrow token, the push key.
    @objc func configure(_ call: CAPPluginCall) {
        guard let token = call.getString("fetchToken"), !token.isEmpty, let host = call.getString("host") else {
            return call.reject("Faltan datos", "INVALID_ARGUMENT")
        }
        let config = FaroNoticeConfig(mode: call.getString("mode") ?? "tailscale", host: host, port: call.getInt("port") ?? 80, url: call.getString("url"), fetchToken: token, hostname: call.getString("hostname"))
        guard let key = call.getString("key").flatMap({ Data(base64Encoded: $0) }), key.count == 32 else {
            return call.reject("Faltan datos", "INVALID_ARGUMENT")
        }
        guard config.save(key: key) else { return call.reject("No pude guardarlo en el llavero", "KEYCHAIN_ERROR") }
        FaroBackground.shared.schedule()
        call.resolve()
    }

    @objc func forget(_ call: CAPPluginCall) {
        FaroLockScreen.forgetPairing()
        Task { @MainActor in
            FaroNotificationDelegate.shared.forgetPending()
            await FaroNoticeCategories.shared.forget()
            call.resolve()
        }
    }

    @objc func registerPush(_ call: CAPPluginCall) {
        FaroPush.register { result in
            switch result {
            case .success(let token): call.resolve(["token": token, "environment": FaroPush.environment, "topic": Bundle.main.bundleIdentifier ?? ""])
            case .failure(let error): call.reject(error.localizedDescription, "PUSH_UNAVAILABLE")
            }
        }
    }

    /// All registration paths merge through the same durable registry, including the web view.
    @objc func registerCategories(_ call: CAPPluginCall) {
        let types = (call.getArray("types") as? [[String: Any]]) ?? []
        let categories = types.compactMap { FaroNotice.category(from: $0) }
        Task {
            await FaroNoticeCategories.shared.register(categories)
            call.resolve()
        }
    }

    /// Removes delivered notifications for these notices, whichever path posted them (pushes included).
    @objc func clear(_ call: CAPPluginCall) {
        let ids = (call.getArray("ids") as? [String]) ?? []
        Task {
            await FaroNotice.clear(ids)
            call.resolve()
        }
    }

    /// The notices this phone really showed (the extension's record, the app's, and its lock screen), for the web view
    /// to confirm to the Mac. An object with the list, never the plugin itself (see ui/src/api/notices/local.ts).
    @objc func shown(_ call: CAPPluginCall) {
        Task {
            let ids = await FaroNotice.shownIds()
            call.resolve(["ids": ids])
        }
    }

    /// The web view has these notices live (it said them in its window or marked them seen): a push for one that
    /// arrives with Faro in front stays hidden (willPresent).
    @objc func handled(_ call: CAPPluginCall) {
        FaroHandled.shared.add((call.getArray("ids") as? [String]) ?? [])
        call.resolve()
    }

    /// The background refresh, now (Ajustes › Avisos: proves the path works without waiting for iOS).
    @objc func checkNow(_ call: CAPPluginCall) {
        Task {
            let ok = await FaroBackground.shared.run(budget: 20, counted: false)
            call.resolve(["ok": ok])
        }
    }
}
