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
/// Pause detection uses the sample clock, so a busy renderer or a short pipe read cannot split a word.
final class CompanionSpeech {
  typealias Start = (@escaping (SpeechUpdate) -> Void) -> SpeechInput
  private let start: Start
  private let send: ([String: String]) -> Void
  private let finish: (String?) -> Void
  private var bytes = Data()
  private var before: [(samples: [Int16], audible: Bool)] = []
  private var request: SpeechInput?
  private var generation = 0
  private var partial = ""
  private var prefix = ""
  private var rotating = false
  private var quiet = 0
  private var frames = 0
  private var finishing = false
  private var eof = false
  private var stopped = false

  init(start: @escaping Start, send: @escaping ([String: String]) -> Void, finish: @escaping (String?) -> Void) {
    self.start = start
    self.send = send
    self.finish = finish
  }

  func receive(_ data: Data) {
    guard !eof, !stopped else { return }
    bytes.append(data)
    // Do not hold a backlog of live commands if a recognition task stalls while closing.
    guard bytes.count <= 4 * 16000 * 2 else { return stop("timeout") }
    drain()
  }

  func endInput() {
    guard !stopped else { return }
    guard bytes.count.isMultiple(of: 2) else { return stop("invalid_audio") }
    eof = true
    drain()
  }

  private func stop(_ code: String?) {
    stopped = true
    request?.cancel()
    request = nil
    before.removeAll()
    bytes.removeAll()
    partial = ""
    prefix = ""
    finish(code)
  }

  private func drain() {
    let size = 320 // 20 ms of signed, little-endian PCM on the Mac
    while !finishing && !stopped && (bytes.count >= size * 2 || (eof && !bytes.isEmpty)) {
      var samples = [Int16](repeating: 0, count: size)
      let count = samples.withUnsafeMutableBytes { bytes.copyBytes(to: $0) }
      bytes.removeFirst(count)
      let energy = samples.reduce(0.0) { $0 + Double($1) * Double($1) }
      // Gain and noise suppression are applied at capture. Keep softer consonants after onset.
      let threshold = request == nil ? 0.012 : 0.007
      let audible = energy >= Double(size) * pow(32768 * threshold, 2)
      if let request {
        request.append(samples)
        frames += 1
        quiet = audible ? 0 : quiet + 1
        if quiet >= 26 { endPhrase() } // 520 ms
        // Renew the recognizer inside a long instruction. Prefer a natural break, well before
        // the single-task limit. A final from this request is still only part of the phrase.
        else if (frames >= 30 * 50 && quiet >= 6) || frames >= 45 * 50 { endPhrase(rotate: true) }
      } else {
        // A short break at a rotation may turn out to be the end of the phrase after all.
        if !prefix.isEmpty {
          quiet = audible ? 0 : quiet + 1
          if quiet >= 26 {
            send(["final": prefix])
            prefix = ""
            partial = ""
            before.removeAll(keepingCapacity: true)
            continue
          }
        }
        before.append((samples, audible))
        if before.count > 20 { before.removeFirst() }
        // Ignore isolated clicks. Retain 200 ms of lead-in before the onset window.
        guard before.suffix(10).filter({ $0.audible }).count >= 5 else { continue }
        generation += 1
        let id = generation
        let input = start { [weak self] update in self?.receive(update, id: id) }
        request = input
        frames = before.count
        quiet = 0
        input.append(before.flatMap { $0.samples })
        before.removeAll(keepingCapacity: true)
      }
    }
    if eof && !finishing && !stopped {
      if request != nil { endPhrase() }
      else {
        if !prefix.isEmpty { send(["final": prefix]) }
        stop(nil)
      }
    }
  }

  private func endPhrase(rotate: Bool = false) {
    finishing = true
    rotating = rotate
    let id = generation
    request?.endAudio()
    // Never promote a guess to a command on timeout. Keep the stream alive after EOF until the final.
    DispatchQueue.main.asyncAfter(deadline: .now() + 4) { [self] in
      if !stopped && finishing && generation == id { stop("timeout") }
    }
  }

  private func receive(_ update: SpeechUpdate, id: Int) {
    guard !stopped, request != nil, id == generation else { return }
    switch update {
    case .partial(let piece):
      let text = joined(piece)
      guard text.utf16.count <= 8000 else { return stop("phrase_too_long") }
      if text != partial {
        partial = text
        send(["partial": text])
      }
      return
    case .final(let text):
      if !prefix.isEmpty && text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        return stop("recognition_failed")
      }
      let result = joined(text)
      guard result.utf16.count <= 8000 else { return stop("phrase_too_long") }
      if rotating {
        prefix = result
        if result != partial { send(["partial": result]) }
      } else {
        if !result.isEmpty { send(["final": result]) }
        else if !partial.isEmpty { send(["final": ""]) }
        prefix = ""
      }
    case .failure("no_speech"):
      // Clear the pending interruption too. A later phrase needs its own chance to stop an action.
      if !partial.isEmpty { send(["final": ""]) }
      prefix = ""
    case .failure(let code):
      return stop(code)
    }
    request = nil
    partial = prefix
    finishing = false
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
