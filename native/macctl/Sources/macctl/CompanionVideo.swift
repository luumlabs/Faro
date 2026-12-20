import AppKit
import ApplicationServices
import CoreMedia
import Darwin
import MacCtlCore
import ScreenCaptureKit

/// An explicitly launched, single-display stream. Never a command of the resident engine.
/// Only the panel's pipe receives data. Process exit tears down the stream even if stdout is blocked.
enum CompanionVideo {
    private static func isPipe(_ descriptor: Int32) -> Bool {
        var info = stat()
        guard fstat(descriptor, &info) == 0 else { return false }
        let kind = info.st_mode & S_IFMT
        return kind == S_IFIFO || kind == S_IFSOCK // Node's spawn pipes on macOS use socketpair.
    }

    @MainActor
    static func run(_ argv: [String]) -> Never {
        guard let request = CompanionDisplay(argv, parentPID: getppid()),
              isPipe(STDIN_FILENO), isPipe(STDOUT_FILENO),
              CompanionDisplay.isDesktop(NSRunningApplication(processIdentifier: request.parent)?.bundleIdentifier)
        else { _exit(EX_USAGE) }
        signal(SIGTERM, SIG_DFL)
        signal(SIGPIPE, SIG_DFL)
        // EOF, a bad descriptor, or any input ends the one-way session. No command can change its scope.
        Thread.detachNewThread {
            var byte: UInt8 = 0
            while read(STDIN_FILENO, &byte, 1) < 0 && errno == EINTR {}
            _exit(0)
        }
        let workspace = NSWorkspace.shared.notificationCenter
        for name in [NSWorkspace.sessionDidResignActiveNotification, NSWorkspace.willSleepNotification,
                     NSWorkspace.screensDidSleepNotification, NSWorkspace.willPowerOffNotification] {
            workspace.addObserver(forName: name, object: nil, queue: nil) { _ in _exit(EX_UNAVAILABLE) }
        }
        DistributedNotificationCenter.default().addObserver(
            forName: Notification.Name("com.apple.screenIsLocked"), object: nil, queue: nil
        ) { _ in _exit(EX_UNAVAILABLE) }
        let sink = DisplaySink(request)
        // Keep the main run loop alive to receive lock and sleep notifications. Even a blocked
        // encoder cannot keep an inactive session alive while the application drains its pipe.
        let bounds = sink.bounds
        RunLoop.main.add(Timer(timeInterval: 0.5, repeats: true) { _ in
            DisplaySink.checkSession(request, bounds: bounds)
        }, forMode: .common)
        Task { @MainActor in
            do {
                try await sink.start()
            } catch {
                _exit(Perm.screenRecording ? EX_UNAVAILABLE : EX_NOPERM)
            }
        }
        withExtendedLifetime(sink) { RunLoop.main.run() }
        _exit(EX_UNAVAILABLE)
    }
}

/// Mutable stream state belongs to the main actor, browser and encoding state to the
/// serial encoder. The sample queue only posts to the locked latest-frame slot and timer.
private final class DisplaySink: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    private let request: CompanionDisplay
    private let latest = LatestDisplayFrame<CVPixelBuffer>()
    private let samples = DispatchQueue(label: "com.faro.companion.frames", qos: .userInitiated)
    private let encode = DispatchQueue(label: "com.faro.companion.encode", qos: .userInitiated)
    @MainActor private var stream: SCStream?
    @MainActor private var liveFilter: SCContentFilter?
    @MainActor private var liveConfig: SCStreamConfiguration?
    @MainActor private var sampling = false
    private let timer: DispatchSourceTimer
    private let background = CGColor(gray: 0.18, alpha: 1)
    let bounds: CGRect
    @MainActor private var admitted = [pid_t: String]()
    @MainActor private var updating = false
    @MainActor private var refreshRequested = false
    // Used only by the serial encoder. A static display can go indefinitely without a new sample.
    private var encoder: CompanionDisplayEncoder
    private var prepared = Set<pid_t>()
    private var browsers = [pid_t: String]()
    private var pageFence = CompanionPageFence<BrowserPage>()

    init(_ request: CompanionDisplay) {
        self.request = request
        self.encoder = CompanionDisplayEncoder(request)
        self.bounds = CGDisplayBounds(request.display)
        self.timer = DispatchSource.makeTimerSource(queue: encode)
    }

    static func checkSession(_ request: CompanionDisplay, bounds: CGRect) {
        guard let session = CGSessionCopyCurrentDictionary() as? [String: Any],
              request.sessionActive(parentPID: getppid(), active: CGDisplayIsActive(request.display) != 0,
                  asleep: CGDisplayIsAsleep(request.display) != 0, initial: bounds, current: CGDisplayBounds(request.display),
                  onConsole: (session[kCGSessionOnConsoleKey as String] as? NSNumber)?.boolValue,
                  locked: (session["CGSSessionScreenIsLocked"] as? NSNumber)?.boolValue == true)
        else { _exit(EX_UNAVAILABLE) }
        guard Perm.screenRecording else { _exit(EX_NOPERM) }
    }

    private func checkSession() { Self.checkSession(request, bounds: bounds) }

    /// A fixed exclusion list would expose apps launched between samples, even if they had
    /// already exited by the time the encoder inspected the screen. Include only known owners.
    @MainActor
    private func selection() async throws -> (SCContentFilter, SCDisplay, [pid_t: String]) {
        let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: false)
        checkSession()
        guard let display = content.displays.first(where: { $0.displayID == request.display }) else { _exit(EX_UNAVAILABLE) }
        let records = content.applications.map {
            AppRecord(name: "", bundleId: $0.bundleIdentifier, pid: $0.processID)
        }
        let candidates = request.allowed(records, ownPID: getpid(), deny: Safety.deny, accessibility: Perm.accessibility)
        let browserApps = candidates.filter { WebPage.isBrowser($0.value) }
        // Never include an unverified browser, even for the first frame. An inaccessible browser
        // should not prevent a different, permitted application on the display from being seen.
        let safe: Set<pid_t> = await withCheckedContinuation { ready in
            encode.async {
                guard self.browsers.isEmpty || Perm.accessibility else { _exit(EX_UNAVAILABLE) }
                var verified = [pid_t: String]()
                var initial = Set<BrowserPage>()
                for (pid, bundle) in browserApps {
                    if let pages = try? self.checkBrowsers([pid: bundle]), !pages.isEmpty {
                        verified[pid] = bundle
                        initial.formUnion(pages)
                    }
                }
                self.browsers.merge(verified) { _, new in new }
                if initial != self.pageFence.pages {
                    self.encoder.invalidate()
                    _ = self.latest.take()
                    self.pageFence.observe(initial, at: mach_absolute_time())
                }
                ready.resume(returning: Set(verified.keys))
            }
        }
        let allowed = candidates.filter { !WebPage.isBrowser($0.value) || safe.contains($0.key) }
        let visible = content.applications.filter { allowed[$0.processID] == $0.bundleIdentifier }
        guard !visible.isEmpty else { _exit(EX_UNAVAILABLE) }
        let filter = SCContentFilter(display: display, including: visible, exceptingWindows: [])
        return (filter, display, allowed)
    }

    /// A launch can race an earlier enumeration. Coalesce notifications and serialize filter
    /// updates so that an older enumeration can never replace the newer one.
    @MainActor
    private func scheduleRefresh() {
        refreshRequested = true
        guard let stream, !updating else { return }
        updating = true
        Task { @MainActor in
            defer { updating = false }
            do {
                while refreshRequested {
                    try await Task.sleep(for: .milliseconds(180))
                    refreshRequested = false
                    let (filter, _, owners) = try await selection()
                    if owners != admitted {
                        try await stream.updateContentFilter(filter)
                        admitted = owners
                        liveFilter = filter
                        let verified = owners.filter { WebPage.isBrowser($0.value) }
                        let changedAt = mach_absolute_time()
                        encode.async {
                            self.browsers = verified
                            self.prepared.formIntersection(verified.keys)
                            self.encoder.invalidate()
                            self.pageFence.observe(self.pageFence.pages, at: changedAt)
                            _ = self.latest.take()
                            self.timer.schedule(deadline: .now(), repeating: .seconds(1))
                        }
                    }
                }
            } catch { _exit(EX_UNAVAILABLE) }
        }
    }

    @MainActor
    func start() async throws {
        checkSession()
        // A hung permission service or a stream that never yields a usable first frame must not linger.
        alarm(20)
        for name in [NSWorkspace.didLaunchApplicationNotification, NSWorkspace.didTerminateApplicationNotification,
                     NSWorkspace.didActivateApplicationNotification] {
            NSWorkspace.shared.notificationCenter.addObserver(forName: name, object: nil, queue: .main) { [weak self] event in
                guard let app = event.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication else { return }
                MainActor.assumeIsolated {
                    guard let self else { return }
                    let pid = app.processIdentifier
                    if name == NSWorkspace.didTerminateApplicationNotification {
                        if self.admitted[pid] != nil { self.scheduleRefresh() }
                    } else if self.admitted[pid] == nil, let id = app.bundleIdentifier,
                              !self.request.exclude(pid: pid, ownPID: getpid(), bundle: id, deny: Safety.deny, accessibility: Perm.accessibility) {
                        self.scheduleRefresh()
                    }
                }
            }
        }
        let (filter, display, owners) = try await selection()
        admitted = owners
        guard let size = CompanionDisplay.fit(width: display.width, height: display.height) else { _exit(EX_UNAVAILABLE) }
        let config = SCStreamConfiguration()
        config.width = size.width
        config.height = size.height
        config.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(request.fps))
        config.pixelFormat = kCVPixelFormatType_32BGRA
        config.queueDepth = 4
        config.scalesToFit = true
        config.backgroundColor = background
        if #available(macOS 14.2, *) { config.includeChildWindows = false }
        config.capturesAudio = false
        config.showsCursor = true
        let source = SCStream(filter: filter, configuration: config, delegate: self)
        timer.setEventHandler { [weak self] in autoreleasepool { self?.send() } }
        timer.resume()
        try source.addStreamOutput(self, type: .screen, sampleHandlerQueue: samples)
        try await source.startCapture()
        stream = source
        liveFilter = filter
        liveConfig = config
        timer.schedule(deadline: .now(), repeating: .seconds(1))
        if refreshRequested { scheduleRefresh() }
    }

    /// A static display may not redraw after a first, transitional frame was discarded.
    /// Ask for a fresh sample under the exact same filter. Never sample the unfiltered display.
    @MainActor
    private func requestFreshSample() async {
        guard !sampling, !updating, let filter = liveFilter, let config = liveConfig else { return }
        sampling = true
        defer { sampling = false }
        checkSession()
        let started = mach_absolute_time()
        guard let sample = try? await SCScreenshotManager.captureSampleBuffer(contentFilter: filter, configuration: config),
              !updating, liveFilter === filter, let image = sample.imageBuffer else { return }
        checkSession()
        guard latest.replace(image, displayTime: started) else { return }
        timer.schedule(deadline: .now(), repeating: .seconds(1))
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        _exit(Perm.screenRecording ? EX_UNAVAILABLE : EX_NOPERM)
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, sample.isValid,
              let fields = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
              let value = fields.first?[.status] as? Int, let status = SCFrameStatus(rawValue: value)
        else { _exit(EX_UNAVAILABLE) }
        switch status {
        case .idle: return
        case .started, .complete:
            guard let buffer = sample.imageBuffer else {
                if status == .started { return }
                _exit(EX_UNAVAILABLE)
            }
            let stamp = (fields.first?[.displayTime] as? NSNumber)?.uint64Value ?? 0
            guard latest.replace(buffer, displayTime: stamp) else { return }
            // Inspect new frames immediately, not after an unrelated 0.5–1 s timer tick.
            // A single timer coalesces deliveries when OCR or the pipe is slow.
            timer.schedule(deadline: .now(), repeating: .seconds(1))
        case .blank, .suspended, .stopped: _exit(EX_UNAVAILABLE)
        @unknown default: _exit(EX_UNAVAILABLE)
        }
    }

    private enum ReadingError: Error { case changed }

    /// Browser pages can change inside a permitted application. Check them before encoding.
    /// No AX tree traversal on idle heartbeats or when no browser is part of the stream.
    private struct BrowserPage: Hashable {
        let area: AXUIElement
        let attribute: String
        let place: String

        init(_ area: AXUIElement, _ attribute: String) throws {
            guard let place = WebPage.place(of: AXH.stringify(AXH.get(area, attribute))) else { throw ReadingError.changed }
            if CompanionDisplay.privatePage(place) { throw ReadingError.changed }
            self.area = area
            self.attribute = attribute
            self.place = place
        }

        static func == (lhs: Self, rhs: Self) -> Bool {
            lhs.place == rhs.place && lhs.attribute == rhs.attribute && CFEqual(lhs.area, rhs.area)
        }

        func hash(into hasher: inout Hasher) {
            hasher.combine(place)
            hasher.combine(attribute)
            hasher.combine(CFHash(area))
        }

        func check() throws {
            let now = WebPage.place(of: AXH.stringify(AXH.get(area, attribute)))
            if !CompanionDisplay.confirmsPublicPage(place, now: now) { throw ReadingError.changed }
        }
    }

    private func checkBrowsers(_ browsers: [pid_t: String]) throws -> [BrowserPage] {
        if browsers.isEmpty { return [] }
        guard Perm.accessibility else { _exit(EX_UNAVAILABLE) }
        var pages = [BrowserPage]()
        let visible = Windows.onScreen().filter {
            browsers[$0.pid] != nil && $0.layer == 0 && $0.alpha > 0 &&
                $0.bounds.width > 1 && $0.bounds.height > 1 && $0.bounds.intersects(bounds)
        }
        for (pid, windows) in Dictionary(grouping: visible, by: \.pid) {
            guard let bundle = browsers[pid] else { continue }
            let app = AXH.appElement(pid)
            if WebPage.isChromium(bundle), prepared.insert(pid).inserted {
                AXH.set(app, "AXEnhancedUserInterface", kCFBooleanTrue)
            }
            let (raw, error) = AXH.copy(app, kAXWindowsAttribute)
            guard error == .success else { throw ReadingError.changed }
            let items = AXH.elements(raw).compactMap { el in AXH.frame(el).map { (el, $0) } }
            for (index, surface) in windows.enumerated() {
                if items.contains(where: { VisibleWindow.sameFrame($0.1, surface.bounds) }) { continue }
                // Some AppKit browsers put the traffic lights on a separate surface. Its owner
                // must be immediately below, with AX title controls in the same location.
                guard index + 1 < windows.count,
                      let owner = items.first(where: { VisibleWindow.sameFrame($0.1, windows[index + 1].bounds) }),
                      VisibleWindow.titleAccessory(surface.bounds, title: surface.title, owner: owner.1,
                          buttons: AXH.titleButtonFrames(owner.0), requireButtons: true)
                else { throw ReadingError.changed }
            }
            for (item, frame) in items where windows.contains(where: { VisibleWindow.sameFrame(frame, $0.bounds) }) {
                let areas = Pages.top(of: item)
                if areas.isEmpty {
                    // Safari can report a document on the window while its web tree is loading.
                    pages.append(try BrowserPage(item, kAXDocumentAttribute))
                } else {
                    pages += try areas.map { try BrowserPage($0, kAXURLAttribute) }
                }
            }
        }
        return pages
    }

    private func send() {
        checkSession()
        // Dispatch timers coalesce ticks during expensive OCR or backpressure. Never catch up in a burst.
        let now = ProcessInfo.processInfo.systemUptime
        let delay = encoder.delay(at: now)
        if delay > 0 {
            timer.schedule(deadline: .now() + delay, repeating: .seconds(1))
            return
        }
        let packet: Data
        do {
            guard let next = try encoder.tick(latest, at: now, beforeEncode: { captured in
                guard let current = try? self.checkBrowsers(self.browsers) else {
                    self.pageFence.observe([], at: mach_absolute_time())
                    Task { @MainActor in self.scheduleRefresh() }
                    throw ReadingError.changed
                }
                guard self.pageFence.accepts(Set(current), captured: captured, now: mach_absolute_time()) else { throw ReadingError.changed }
            }) else {
                Task { @MainActor in await self.requestFreshSample() }
                return
            }
            // Recheck just these addresses after Vision/JPEG and before *every* idle replay.
            // Never crawl the browser tree solely to send a heartbeat.
            for page in pageFence.pages { try page.check() }
            packet = next
        } catch ReadingError.changed {
            // A tab was switching. Wait for new pixels rather than replaying the old page
            // or disconnecting on every navigation. Persistent failures hit the watchdog.
            encoder.invalidate()
            return
        } catch { _exit(EX_UNAVAILABLE) }
        do { try PrivateInput.requirePublicDisplay() } catch { _exit(EX_UNAVAILABLE) }
        checkSession()
        do { try FileHandle.standardOutput.write(contentsOf: packet) } catch { _exit(EX_UNAVAILABLE) }
        alarm(10)
    }
}
