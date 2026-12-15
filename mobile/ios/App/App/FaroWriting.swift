// Shared by the iOS bridge and the sandboxed Mac helper. No files, accounts,
// tools or application context. Only the current scratchpad crosses this boundary.
import Foundation
#if canImport(FoundationModels)
import FoundationModels
#endif

enum FaroWriting {
    static var available: Bool {
        #if canImport(FoundationModels)
        if #available(iOS 26, macOS 26, *) {
            if case .available = SystemLanguageModel.default.availability { return true }
        }
        #endif
        return false
    }

    static func answer(_ text: String) async throws -> String {
        guard !text.isEmpty, text.utf8.count <= 6000 else { throw Failure.invalid }
        #if canImport(FoundationModels)
        if #available(iOS 26, macOS 26, *), available {
            let session = LanguageModelSession(instructions:
                "You are Faro, a private writing assistant. Reply in the language of the latest request. Work only with the supplied text. Never claim to visit websites, send messages or perform external actions. Use concise plain text.")
            let result = try await session.respond(to: text, options: GenerationOptions(maximumResponseTokens: 600))
            let reply = result.content.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !reply.isEmpty else { throw Failure.invalid }
            return reply
        }
        #endif
        throw Failure.unavailable
    }
    enum Failure: Error { case invalid, unavailable }
}

#if os(iOS)
import Capacitor
@objc(FaroWritingPlugin)
public class FaroWritingPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "FaroWritingPlugin"
    public let jsName = "FaroWriting"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "write", returnType: CAPPluginReturnPromise)
    ]
    @objc func status(_ call: CAPPluginCall) {
        let store = Bundle.main.object(forInfoDictionaryKey: "FaroDistribution") as? String == "app-store"
        call.resolve(["available": FaroWriting.available, "store": store])
    }
    @objc func write(_ call: CAPPluginCall) {
        guard let prompt = call.getString("prompt") else { call.reject("invalid"); return }
        Task {
            do {
                let text = try await FaroWriting.answer(prompt)
                call.resolve(["text": text])
            } catch { call.reject("unavailable") }
        }
    }
}
#elseif os(macOS)
@main
struct WritingCommand {
    static func main() async {
        if CommandLine.arguments == [CommandLine.arguments[0], "status"] {
            print(FaroWriting.available ? "ready" : "unavailable")
            return
        }
        let data = FileHandle.standardInput.readDataToEndOfFile()
        guard let prompt = String(data: data, encoding: .utf8),
              let reply = try? await FaroWriting.answer(prompt) else { exit(1) }
        print(reply)
    }
}
#endif
