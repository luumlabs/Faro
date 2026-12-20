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

private final class DisplaySink: NSObject, SCStreamOutput, SCStreamDelegate {
    private let request: CompanionDisplay
    private let latest = LatestDisplayFrame<CVPixelBuffer>()
    private let samples = DispatchQueue(label: "com.faro.companion.frames", qos: .userInitiated)
    private let encode = DispatchQueue(label: "com.faro.companion.encode", qos: .userInitiated)
    private var stream: SCStream?
    private var timer: DispatchSourceTimer?
    let bounds: CGRect
    private var excluded = Set<pid_t>()
    // Used only by the serial encoder. A static display can go indefinitely without a new sample.
    private var encoder: CompanionDisplayEncoder
    private var prepared = Set<pid_t>()

    init(_ request: CompanionDisplay) {
        self.request = request
        self.encoder = CompanionDisplayEncoder(request)
        self.bounds = CGDisplayBounds(request.display)
    }

    static func checkSession(_ request: CompanionDisplay, bounds: CGRect) {
        guard getppid() == request.parent, CGDisplayIsActive(request.display) != 0,
              CGDisplayIsAsleep(request.display) == 0, CGDisplayBounds(request.display) == bounds,
              let session = CGSessionCopyCurrentDictionary() as? [String: Any],
              (session[kCGSessionOnConsoleKey as String] as? NSNumber)?.boolValue == true,
              (session["CGSSessionScreenIsLocked"] as? NSNumber)?.boolValue != true
        else { _exit(EX_UNAVAILABLE) }
        guard Perm.screenRecording else { _exit(EX_NOPERM) }
    }

    private func checkSession() { Self.checkSession(request, bounds: bounds) }

    @MainActor
    func start() async throws {
        checkSession()
        // A hung permission service or a stream that never yields a usable first frame must not linger.
        alarm(20)
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
        checkSession()
        guard let display = content.displays.first(where: { $0.displayID == request.display }),
              let size = CompanionDisplay.fit(width: display.width, height: display.height) else { _exit(EX_UNAVAILABLE) }
        let trusted = Perm.accessibility
        let hidden = content.applications.filter {
            request.exclude(pid: $0.processID, ownPID: getpid(), bundle: $0.bundleIdentifier,
                            deny: Safety.deny, accessibility: trusted)
        }
        excluded = Set(hidden.map(\.processID))
        guard excluded.contains(request.parent) else { _exit(EX_UNAVAILABLE) }
        // Application-wide exclusions also cover new panel, cursor and marker windows.
        let filter = SCContentFilter(display: display, excludingApplications: hidden, exceptingWindows: [])
        let config = SCStreamConfiguration()
        config.width = size.width
        config.height = size.height
        config.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(request.fps))
        config.pixelFormat = kCVPixelFormatType_32BGRA
        config.queueDepth = 4
        config.scalesToFit = true
        config.capturesAudio = false
        config.showsCursor = true
        let source = SCStream(filter: filter, configuration: config, delegate: self)
        stream = source
        try source.addStreamOutput(self, type: .screen, sampleHandlerQueue: samples)
        try await source.startCapture()
        let clock = DispatchSource.makeTimerSource(queue: encode)
        clock.setEventHandler { [weak self] in autoreleasepool { self?.send() } }
        clock.schedule(deadline: .now() + .milliseconds(100), repeating: .milliseconds(1000 / request.fps))
        timer = clock
        clock.resume()
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) { _exit(EX_UNAVAILABLE) }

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
            latest.replace(buffer)
        case .blank, .suspended, .stopped: _exit(EX_UNAVAILABLE)
        @unknown default: _exit(EX_UNAVAILABLE)
        }
    }

    /// The exclusion list is fixed at stream creation. If a protected app subsequently appears,
    /// or a visible browser navigates to a password manager, stop before releasing any more data.
    private func checkPrivacy() throws {
        try PrivateInput.requirePublicDisplay()
        let trusted = Perm.accessibility
        var checked = Set<pid_t>()
        for window in Windows.onScreen() where window.alpha > 0 && window.bounds.intersects(bounds) {
            let pid = window.pid
            guard !excluded.contains(pid), checked.insert(pid).inserted,
                  let bundle = NSRunningApplication(processIdentifier: pid)?.bundleIdentifier else { continue }
            if request.exclude(pid: pid, ownPID: getpid(), bundle: bundle, deny: Safety.deny, accessibility: trusted) {
                _exit(EX_NOPERM)
            }
            guard WebPage.isBrowser(bundle) else { continue }
            let app = AXH.appElement(pid)
            if WebPage.isChromium(bundle), prepared.insert(pid).inserted {
                AXH.set(app, "AXEnhancedUserInterface", kCFBooleanTrue)
            }
            let (raw, error) = AXH.copy(app, kAXWindowsAttribute)
            guard error == .success else { _exit(EX_NOPERM) }
            for item in AXH.elements(raw) where AXH.frame(item)?.intersects(bounds) == true {
                if AXH.bool(AXH.get(item, kAXMinimizedAttribute)) == true { continue }
                if Pages.places(Pages.top(of: item)).contains(where: CompanionDisplay.privatePage) { _exit(EX_NOPERM) }
            }
        }
    }

    private func send() {
        checkSession()
        // Dispatch timers coalesce ticks during expensive OCR or backpressure. Never catch up in a burst.
        let next: Data?
        do { next = try encoder.tick(latest, at: ProcessInfo.processInfo.systemUptime) } catch { _exit(EX_UNAVAILABLE) }
        guard let packet = next else { return }
        do { try checkPrivacy() } catch { _exit(EX_NOPERM) }
        checkSession()
        do { try FileHandle.standardOutput.write(contentsOf: packet) } catch { _exit(EX_UNAVAILABLE) }
        alarm(10)
    }
}
