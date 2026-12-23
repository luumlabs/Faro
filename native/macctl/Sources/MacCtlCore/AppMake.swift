import Foundation

/// What an app is made with, where it changes how Faro writes in it and clicks it.
public enum AppMake: String, Sendable {
    /// AppKit or SwiftUI: a field that holds the focus hears what is written in it through accessibility.
    case native
    /// Chromium and what is built on it (Electron): the page is behind a copy of itself made for accessibility.
    case chromium
    /// An iPad app, or one drawn by its own toolkit, behind a layer that says yes to what is written and does not pass it
    /// on. Finder too: a file's name written so changes what its list shows, and not the file.
    case ported

    public static func of(bundleId: String?, info: [String: Any], frameworks: [String]) -> AppMake {
        if WebPage.isChromium(bundleId) || frameworks.contains(where: { ["Electron Framework.framework", "Chromium Embedded Framework.framework"].contains($0) }) {
            return .chromium
        }
        if bundleId == "com.apple.finder" || info["UIDeviceFamily"] != nil || info["LSRequiresIPhoneOS"] as? Bool == true
            || frameworks.contains("FlutterMacOS.framework") { return .ported }
        return .native
    }
}
