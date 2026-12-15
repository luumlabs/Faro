// Biometry.swift — which biometry this device approves with, so the page names it as the device's own sheet does.
//
// An iPhone SE and most iPads have Touch ID, not Face ID, and the iPad app on a Vision Pro has Optic ID. The approval
// key asks for whichever the device has
// (ApprovalKey.swift, .biometryCurrentSet), and the page says that name beside an approval and in its errors.

import LocalAuthentication

public enum Biometry {
    /// "faceID", "touchID", "opticID" or "none": the kind, as the page reads it (ui/src/api/platform.ts).
    public static func kind(_ type: LABiometryType) -> String {
        switch type {
        case .faceID: return "faceID"
        case .touchID: return "touchID"
        default:
            if #available(iOS 17.0, macOS 14.0, *), type == .opticID { return "opticID" }
            return "none"
        }
    }

    /// This device's kind, enrolled or not: biometryType is set by canEvaluatePolicy whatever it answers.
    public static func current() -> String {
        let context = LAContext()
        var error: NSError?
        _ = context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error)
        return kind(context.biometryType)
    }
}
