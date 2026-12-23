import AVFoundation
import Foundation
import Speech

enum SpeechUpdate {
  case partial(String)
  case final(String)
  case failure(String)
}

protocol SpeechInput {
  func append(_ samples: [Int16])
  func endAudio()
  func cancel()
}

/// One recognizer at a time. Its callbacks and all changes to this stream run on the main queue.
/// Where a phrase begins and ends is for the app to say (shared/companion-ear.ts). Here its audio goes in as it comes,
/// and an end asks for its words: one final for each end, in the same order.
final class CompanionSpeech {
  typealias Start = (@escaping (SpeechUpdate) -> Void) -> SpeechInput
  private let start: Start
  private let send: ([String: String]) -> Void
  private let finish: (String?) -> Void
  private var bytes = Data()
  /// Audio still to be heard. An empty one is the end of the phrase.
  private var packets: [Data] = []
  private var request: SpeechInput?
  private var generation = 0
  private var partial = ""
  /// The words of a request that the framework closed by itself in the middle of a phrase.
  private var prefix = ""
  private var finishing = false
  private var eof = false
  private var stopped = false

  init(start: @escaping Start, send: @escaping ([String: String]) -> Void, finish: @escaping (String?) -> Void) {
    self.start = start
    self.send = send
    self.finish = finish
  }

  /// Each packet: its length in four bytes, little-endian, and that much signed 16 kHz mono PCM.
  func receive(_ data: Data) {
    guard !eof, !stopped else { return }
    bytes.append(data)
    while bytes.count >= 4 {
      let size = bytes.prefix(4).enumerated().reduce(0) { $0 | Int($1.element) << (8 * $1.offset) }
      // Two minutes. The app never sends more than one window of a phrase at a time.
      guard size <= 120 * 32000, size.isMultiple(of: 2) else { return stop("invalid_audio") }
      guard bytes.count >= 4 + size else { break }
      packets.append(Data(bytes.dropFirst(4).prefix(size)))
      bytes = Data(bytes.dropFirst(4 + size))
    }
    drain()
  }

  func endInput() {
    guard !stopped else { return }
    guard bytes.isEmpty else { return stop("invalid_audio") }
    eof = true
    drain()
  }

  private func stop(_ code: String?) {
    stopped = true
    request?.cancel()
    request = nil
    packets.removeAll()
    bytes.removeAll()
    partial = ""
    prefix = ""
    finish(code)
  }

  private func drain() {
    while !finishing && !stopped && !packets.isEmpty {
      let packet = packets.removeFirst()
      guard !packet.isEmpty else {
        if request == nil { say(prefix) } else { endPhrase() }
        continue
      }
      if request == nil {
        generation += 1
        let id = generation
        request = start { [weak self] update in self?.receive(update, id: id) }
      }
      var samples = [Int16](repeating: 0, count: packet.count / 2)
      _ = samples.withUnsafeMutableBytes { packet.copyBytes(to: $0) }
      request?.append(samples.map { Int16(littleEndian: $0) })
    }
    if eof && !finishing && !stopped { stop(nil) }
  }

  private func endPhrase() {
    finishing = true
    let id = generation
    request?.endAudio()
    // Never promote a guess to a command on timeout. Keep the stream alive after EOF until the final.
    DispatchQueue.main.asyncAfter(deadline: .now() + 4) { [self] in
      if !stopped && finishing && generation == id { stop("timeout") }
    }
  }

  private func say(_ text: String) {
    send(["final": text])
    prefix = ""
    partial = ""
  }

  private func receive(_ update: SpeechUpdate, id: Int) {
    guard !stopped, request != nil, id == generation else { return }
    var text = prefix
    switch update {
    case .partial(let piece): text = joined(piece)
    case .final(let piece): text = joined(piece)
    case .failure("no_speech"): break
    case .failure(let code): return stop(code)
    }
    guard text.utf16.count <= 8000 else { return stop("phrase_too_long") }
    if case .partial = update {
      if text != partial && !finishing {
        partial = text
        send(["partial": text])
      }
      return
    }
    request = nil
    if finishing {
      finishing = false
      say(text)
    } else {
      prefix = text
      if text != partial { send(["partial": text]) }
      partial = text
    }
    drain()
  }

  private func joined(_ piece: String) -> String {
    let text = piece.trimmingCharacters(in: .whitespacesAndNewlines)
    if prefix.isEmpty { return text }
    return text.isEmpty ? prefix : prefix + " " + text
  }
}

func speechLine(_ obj: [String: Any]) {
  guard var data = try? JSONSerialization.data(withJSONObject: obj) else { exit(1) }
  data.append(0x0a)
  do { try FileHandle.standardOutput.write(contentsOf: data) }
  catch { exit(1) }
}

func speechFailure(_ code: String) -> Never {
  speechLine(["error": code, "code": code])
  exit(1)
}

private final class AppleSpeechInput: SpeechInput {
  private let request = SFSpeechAudioBufferRecognitionRequest()
  private let task: SFSpeechRecognitionTask
  private let format: AVAudioFormat

  static func check(_ recognizer: SFSpeechRecognizer) {
    // This mode never prompts. The user may revoke access while the panel stays open.
    guard SFSpeechRecognizer.authorizationStatus() == .authorized else { speechFailure("no_permission") }
    guard recognizer.supportsOnDeviceRecognition else { speechFailure("on_device_unavailable") }
    guard recognizer.isAvailable else { speechFailure("unavailable") }
  }

  init(_ recognizer: SFSpeechRecognizer, errorCode: @escaping (Error) -> String, update: @escaping (SpeechUpdate) -> Void) {
    guard let mono = AVAudioFormat(standardFormatWithSampleRate: 16000, channels: 1) else { speechFailure("invalid_audio") }
    format = mono
    request.taskHint = .dictation
    request.shouldReportPartialResults = true
    request.addsPunctuation = true
    request.requiresOnDeviceRecognition = true
    Self.check(recognizer)
    guard request.requiresOnDeviceRecognition else { speechFailure("on_device_unavailable") }
    task = recognizer.recognitionTask(with: request) { result, error in
      if let error { return update(.failure(errorCode(error))) }
      guard let result else { return }
      let text = result.bestTranscription.formattedString
      update(result.isFinal ? .final(text) : .partial(text))
    }
  }

  func append(_ samples: [Int16]) {
    let length = AVAudioFrameCount(samples.count)
    guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: length),
          let channel = buffer.floatChannelData?[0] else { speechFailure("invalid_audio") }
    buffer.frameLength = length
    for i in samples.indices { channel[i] = Float(samples[i]) / 32768 }
    request.append(buffer)
  }

  func endAudio() { request.endAudio() }
  func cancel() { task.cancel() }
}

/// Audio comes only from the caller's pipe. No microphone, files, transcripts in diagnostics or permission prompts.
func runCompanionSpeech(_ tag: String, errorCode: @escaping (Error) -> String) -> Never {
  guard tag.utf8.count <= 40, tag.range(of: #"^[A-Za-z]{2,3}([-_][A-Za-z0-9]{2,8})+$"#, options: .regularExpression) != nil else {
    speechFailure("unsupported_locale")
  }
  guard SFSpeechRecognizer.authorizationStatus() == .authorized else { speechFailure("no_permission") }
  guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: tag)) else { speechFailure("unsupported_locale") }
  AppleSpeechInput.check(recognizer)
  recognizer.queue = .main
  let stream = CompanionSpeech(
    start: { AppleSpeechInput(recognizer, errorCode: errorCode, update: $0) },
    send: { speechLine($0) },
    finish: { code in
      if let code { speechFailure(code) }
      exit(0)
    })
  readSpeechPipe(stream)
}

func readSpeechPipe(_ stream: CompanionSpeech) -> Never {
  speechLine(["ready": true, "onDevice": true])
  DispatchQueue.global(qos: .userInitiated).async {
    var buffer = [UInt8](repeating: 0, count: 4096)
    while true {
      let count = read(STDIN_FILENO, &buffer, buffer.count)
      if count < 0 {
        if errno == EINTR { continue }
        speechFailure("invalid_audio")
      }
      if count == 0 {
        DispatchQueue.main.sync { stream.endInput() }
        return
      }
      let data = Data(buffer.prefix(count))
      DispatchQueue.main.sync { stream.receive(data) }
    }
  }
  dispatchMain()
}
