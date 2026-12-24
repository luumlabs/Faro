import type { CapacitorConfig } from '@capacitor/cli'

// Faro for the phone: a Capacitor shell around the shared web UI (ui/dist).
// Loaded by the Capacitor CLI through Node's built-in TypeScript stripping (TypeScript 7
// has no transpileModule API), so keep this file to plain, type-only TypeScript.
const config: CapacitorConfig = {
  appId: 'com.faro.mobile',
  appName: 'Faro',
  webDir: '../ui/dist',
  backgroundColor: '#141414',
  ios: {
    // The UI handles safe areas itself (viewport-fit=cover + env(safe-area-inset-*)).
    contentInset: 'never',
    backgroundColor: '#141414',
    preferredContentMode: 'mobile',
  },
  experimental: {
    ios: {
      spm: {
        // `cap sync` writes `platforms: [.iOS(.v18)]` into CapApp-SPM/Package.swift (from the
        // project's IPHONEOS_DEPLOYMENT_TARGET = 18.1, required by TailscaleKit); `.v18`
        // only exists in PackageDescription 6.0+.
        swiftToolsVersion: '6.0',
      },
    },
  },
  // The page origin stays capacitor://localhost (default iosScheme; the UI's CSP allows
  // `capacitor:`). The UI calls the server over fetch/WebSocket at http://127.0.0.1:<port>
  // (the FaroTailscale loopback forwarder); Info.plist sets NSAllowsLocalNetworking for that,
  // and the server echoes only allowlisted CORS origins, including capacitor://localhost.
  plugins: {
    LocalNotifications: {
      // With Faro on screen a notice is an in-app banner (ui/src/api/notifications.ts), never a system one: a
      // scheduled reminder or brief that fires while the app is open stays silent; the live notice arrives.
      presentationOptions: [],
      // Android's: the lighthouse, in the colour of its light (res/values/colors.xml, faro_beam).
      smallIcon: 'ic_stat_faro',
      iconColor: '#b8502d',
    },
    Keyboard: {
      // The web view keeps its size when the keyboard opens: resizing it ('native') happened in one frame, 0.2 s
      // after the keyboard had landed, and dropped the composer under the keyboard on every send. The native shell
      // (FaroBridgeViewController) tells the page how much the keyboard covers and on which curve instead, and the
      // composer and sheets ride it (ui/src/api/keyboard.ts, styles/chat.css --kb). The plugin still hides the form
      // accessory bar.
      resize: 'none',
      style: 'DEFAULT',
    },
  },
}

export default config
