// faro-voice: on-device speech recognition for Faro. Unsupported local languages fail before
// a recognition request is created; never fall back to a network recognizer.
//
//   faro-voice transcribe --file audio.wav [--locale es-ES]   → {"text": "...", "onDevice": true}
//   faro-voice status [--locale es-ES]                         → {"authorized": bool, "available": bool, "onDevice": bool}
//   faro-voice companion-speech es-ES   (stdin: packets of s16le mono 16 kHz) → NDJSON ready, partial, final, error
import AVFoundation
import Foundation
import Speech

func emit(_ obj: [String: Any]) -> Never {
  let data = (try? JSONSerialization.data(withJSONObject: obj)) ?? Data("{}".utf8)
  FileHandle.standardOutput.write(data)
  exit(obj["error"] == nil ? 0 : 1)
}

// Speech task error codes, independent of the language macOS uses for its diagnostics.
// https://developer.apple.com/documentation/speech/sfspeechrecognitiontask/error
func recognitionFailure(_ error: Error) -> String {
  let speech = error as NSError
  switch (speech.domain, speech.code) {
  case ("kLSRErrorDomain", 201): return "dictation_disabled"
  case ("kLSRErrorDomain", 102): return "on_device_unavailable"
  case ("kLSRErrorDomain", 300): return "unavailable"
  case ("kAFAssistantErrorDomain", 1110): return "no_speech"
  case ("kAFAssistantErrorDomain", 1700): return "no_permission"
  default: return "recognition_failed"
  }
}

let args = CommandLine.arguments
func flag(_ name: String) -> String? {
  guard let i = args.firstIndex(of: "--\(name)"), i + 1 < args.count else { return nil }
  return args[i + 1]
}
let command = args.count > 1 ? args[1] : "status"
if command == "companion-speech" {
  guard args.count == 3 else { speechFailure("usage") }
  runCompanionSpeech(args[2], errorCode: recognitionFailure)
}
let locale = Locale(identifier: flag("locale") ?? "es-ES")

func authorize() -> SFSpeechRecognizerAuthorizationStatus {
  var status = SFSpeechRecognizer.authorizationStatus()
  guard status == .notDetermined else { return status }
  var done = false
  SFSpeechRecognizer.requestAuthorization { s in
    status = s
    done = true
  }
  let deadline = Date().addingTimeInterval(60)
  while !done && Date() < deadline { RunLoop.main.run(until: Date().addingTimeInterval(0.1)) }
  return status
}

guard let recognizer = SFSpeechRecognizer(locale: locale) else { emit(["error": "Idioma no soportado: \(locale.identifier)", "code": "unsupported_locale"]) }

if command == "status" {
  emit(["authorized": SFSpeechRecognizer.authorizationStatus() == .authorized, "available": recognizer.isAvailable, "onDevice": recognizer.supportsOnDeviceRecognition])
}

guard command == "transcribe", let path = flag("file") else { emit(["error": "Uso: faro-voice transcribe --file audio.wav [--locale es-ES]", "code": "usage"]) }
guard recognizer.supportsOnDeviceRecognition else { emit(["error": "El reconocimiento local no está disponible para este idioma. No se inició la transcripción.", "code": "on_device_unavailable"]) }
guard authorize() == .authorized else { emit(["error": "Faro necesita permiso de Reconocimiento de voz (Ajustes del Sistema → Privacidad y seguridad).", "code": "no_permission"]) }
guard recognizer.isAvailable else { emit(["error": "El reconocimiento de voz no está disponible ahora mismo.", "code": "unavailable"]) }

// Authorization may wait while downloaded language support changes. Check again before audio.
guard recognizer.supportsOnDeviceRecognition else { emit(["error": "El reconocimiento local no está disponible para este idioma. No se inició la transcripción.", "code": "on_device_unavailable"]) }

let request = SFSpeechURLRecognitionRequest(url: URL(fileURLWithPath: path))
request.shouldReportPartialResults = false
request.addsPunctuation = true
request.requiresOnDeviceRecognition = true

recognizer.recognitionTask(with: request) { result, error in
  if let result, result.isFinal { emit(["text": result.bestTranscription.formattedString, "onDevice": request.requiresOnDeviceRecognition]) }
  if let error { emit(["error": "Speech recognition did not complete.", "code": recognitionFailure(error)]) }
}
let deadline = Date().addingTimeInterval(90)
while Date() < deadline { RunLoop.main.run(until: Date().addingTimeInterval(0.2)) }
emit(["error": "Tiempo agotado al transcribir", "code": "timeout"])
