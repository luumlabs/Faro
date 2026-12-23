import Foundation
import CoreGraphics
import MacCtlCore

@main
struct MacCtl {
    static func main() {
        let argv = Array(CommandLine.arguments.dropFirst())
        if argv.first == "companion-video" {
            MainActor.assumeIsolated { CompanionVideo.run(argv) }
        }
        if argv == ["companion-escape"] {
            watchEscape()
            return
        }
        // The resident engine: AppKit's run loop on the main thread, requests over stdin.
        if argv.first == "serve" {
            MainActor.assumeIsolated { Serve.run() }
        }
        Task { @MainActor in await once(argv) }
        dispatchMain()
    }

    /// Watch just the physical Escape key while the panel is open. Don't intercept the first press
    /// (it may dismiss a menu in the foreground app), record keystrokes or consume auto-repeat.
    /// stdin is a pipe owned by Electron. EOF ends the watcher even if Electron crashes.
    private static func watchEscape() {
        var down = false
        var esc = DoubleEsc()
        var pipe = pollfd(fd: STDIN_FILENO, events: Int16(POLLIN), revents: 0)
        while poll(&pipe, 1, 25) == 0 {
            let pressed = CGEventSource.keyState(.hidSystemState, key: 53)
            defer { down = pressed }
            if pressed, !down, esc.down(at: ProcessInfo.processInfo.systemUptime) { FileHandle.standardOutput.write(Data("stop\n".utf8)) }
        }
    }

    /// One command, one JSON object on stdout, exit.
    @MainActor
    static func once(_ argv: [String]) async {
        do {
            let args = try ArgParser.parse(argv, specs: Commands.specs)
            let timeout = try args.double("timeout") ?? 30
            guard timeout > 0 else { throw MacCtlError(ErrorCode.invalidArgument, "--timeout must be > 0") }
            Output.startWatchdog(seconds: timeout)
            let result = try await Commands.run(args)
            Output.success(result)
        } catch let e as MacCtlError {
            Output.fail(e)
        } catch {
            Output.fail(MacCtlError(ErrorCode.internalError, String(describing: error)))
        }
    }
}
