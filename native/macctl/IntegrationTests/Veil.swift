// What Notification Center lays over the display while a banner is up: a clear window as large as the screen, over
// every app's, that takes clicks only where it draws. Here it draws one box, over the test app's secure field.
import AppKit

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let screen = NSScreen.screens[0].frame
let veil = NSPanel(contentRect: screen, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
veil.level = NSWindow.Level(23)
veil.isOpaque = false
veil.backgroundColor = .clear
veil.hasShadow = false
let banner = NSBox(frame: NSRect(x: 232, y: 304, width: 396, height: 36))
banner.boxType = .custom
banner.fillColor = .systemGray
veil.contentView?.addSubview(banner)
veil.orderFrontRegardless()
// Gone with the test, however it ends: it holds the other end of this pipe.
Thread.detachNewThread {
    while readLine() != nil {}
    exit(0)
}
DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { print("up"); fflush(stdout) }
app.run()
