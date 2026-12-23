import Foundation
import os

/// A bounded record of local state transitions, elapsed times and numeric result codes, one dated line for each: a
/// return is found by its hour, here and in the base's own log (its «resumed» line, with the socket's share).
/// Neither the SDK nor Go writes to this file. A return to the foreground needs no timer.
final class TailnetJournal: Sendable {
    static let shared = TailnetJournal()
    private static let limit = 512 * 1024
    private let fd: Int32
    private let written: OSAllocatedUnfairLock<Int>

    private convenience init() {
        #if os(iOS)
        let directory = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?
            .appendingPathComponent("Faro", isDirectory: true)
        #else
        let directory: URL? = nil
        #endif
        self.init(directory: directory)
    }

    init(directory: URL?) {
        var file: Int32 = -1
        var bytes = 0
        if let directory {
            try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        }
        if let directory, case let dir = open(directory.path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC), dir >= 0 {
            defer { close(dir) }
            // Retire the two previous cache files, which could include raw node logs.
            // unlink never descends into a directory or follows a final symbolic link.
            for name in ["tailnet.log", "tailnet.1.log"] {
                _ = unlinkat(dir, name, 0)
            }
            let opened = openat(dir, "tailnet-timing.log", O_WRONLY | O_CREAT | O_APPEND | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK, 0o600)
            if opened >= 0 {
                var st = stat()
                if fstat(opened, &st) == 0, st.st_mode & S_IFMT == S_IFREG, st.st_nlink == 1 {
                    file = opened
                    bytes = Int(st.st_size)
                } else {
                    close(opened)
                }
            }
        }
        fd = file
        written = OSAllocatedUnfairLock(initialState: bytes)
        mark("launch")
    }

    deinit {
        if fd >= 0 { close(fd) }
    }

    func mark(_ line: String) {
        guard fd >= 0 else { return }
        written.withLock { bytes in
            let text = "\(Date.now.formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))) faro: \(line)\n"
            let count = text.utf8.count
            guard count <= Self.limit else { return }
            if bytes > Self.limit - count {
                guard ftruncate(fd, 0) == 0 else { return }
                bytes = 0
            }
            let n = text.withCString { write(fd, $0, count) }
            bytes += max(n, 0)
        }
    }

    static func ms(since start: ContinuousClock.Instant) -> Int64 {
        let d = (ContinuousClock.now - start).components
        return d.seconds * 1000 + d.attoseconds / 1_000_000_000_000_000
    }
}
