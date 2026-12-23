// No Speech APIs, permissions, files or microphone. The fake recognizer can deliver a late callback on demand.
import Foundation

final class FakeInput: SpeechInput {
  let update: (SpeechUpdate) -> Void
  var samples: [Int16] = []
  var ends = 0
  var cancelled = false

  init(_ update: @escaping (SpeechUpdate) -> Void) { self.update = update }
  func append(_ data: [Int16]) {
    precondition(ends == 0)
    samples.append(contentsOf: data)
  }
  func endAudio() { ends += 1 }
  func cancel() { cancelled = true }
}

final class Fixture {
  var requests: [FakeInput] = []
  var output: [[String: String]] = []
  var result: [String] = []
  lazy var stream = CompanionSpeech(
    start: { [unowned self] in
      let request = FakeInput($0)
      requests.append(request)
      return request
    },
    send: { [unowned self] in output.append($0) },
    finish: { [unowned self] in result.append($0 ?? "ok") })
}

/// One packet as the app writes it. None at all is the end of a phrase.
func packet(_ sample: Int16 = 0, frames: Int) -> Data {
  let samples = [Int16](repeating: sample.littleEndian, count: frames * 640)
  let size = UInt32(samples.count * 2)
  return withUnsafeBytes(of: size.littleEndian) { Data($0) } + samples.withUnsafeBytes { Data($0) }
}

let end = packet(frames: 0)
let first = packet(810, frames: 7)
let second = packet(-630, frames: 6)

// Test the actual stdin and NDJSON transport. The result arrives asynchronously, just as in Speech.
if CommandLine.arguments.last == "--pipe" {
  final class PipeInput: SpeechInput {
    let update: (SpeechUpdate) -> Void
    init(_ update: @escaping (SpeechUpdate) -> Void) { self.update = update }
    func append(_ samples: [Int16]) { update(.partial("live")) }
    func endAudio() { DispatchQueue.main.async { [self] in update(.final("done")) } }
    func cancel() {}
  }
  readSpeechPipe(CompanionSpeech(
    start: { PipeInput($0) },
    send: { speechLine($0) },
    finish: { exit($0 == nil ? 0 : 1) }))
}

do {
  let f = Fixture()
  // Arbitrary byte boundaries, including a split length and a split Int16.
  f.stream.receive(first.prefix(3))
  f.stream.receive(first.dropFirst(3).prefix(2068))
  precondition(f.requests.isEmpty)
  f.stream.receive(first.dropFirst(2071))
  precondition(f.requests.count == 1)
  let a = f.requests[0]
  precondition(a.samples == [Int16](repeating: 810, count: 7 * 640))
  a.update(.partial("hola"))
  a.update(.partial("hola"))
  a.update(.partial("hola Faro"))
  precondition(f.output == [["partial": "hola"], ["partial": "hola Faro"]])
  // What is said while the last words of a phrase are still coming waits for them.
  f.stream.receive(end + second + end)
  f.stream.endInput()
  precondition(a.ends == 1 && f.requests.count == 1 && f.result.isEmpty)
  a.update(.partial("late guess"))
  a.update(.final(" ¡Hola, Faro! "))
  precondition(f.requests.count == 2 && f.output.last == ["final": "¡Hola, Faro!"])
  let b = f.requests[1]
  precondition(b.ends == 1 && b.samples == [Int16](repeating: -630, count: 6 * 640))
  a.update(.final("late duplicate"))
  a.update(.failure("late error"))
  b.update(.final("Otra frase"))
  b.update(.partial("late guess"))
  precondition(f.result == ["ok"])
  precondition(f.output == [["partial": "hola"], ["partial": "hola Faro"], ["final": "¡Hola, Faro!"], ["final": "Otra frase"]])
}

do {
  let f = Fixture()
  // The framework can close a request by itself. The phrase goes on in another one, and has one final.
  f.stream.receive(first)
  f.requests[0].update(.final("Revisa el texto"))
  f.stream.receive(second)
  f.requests[1].update(.partial("antes"))
  f.stream.receive(end)
  f.requests[1].update(.final("antes de enviarlo"))
  precondition(f.output == [
    ["partial": "Revisa el texto"], ["partial": "Revisa el texto antes"],
    ["final": "Revisa el texto antes de enviarlo"]
  ])
  // An end with nothing open answers with what there is.
  f.stream.receive(end)
  precondition(f.output.last == ["final": ""])
  f.stream.endInput()
  precondition(f.result == ["ok"])
}

do {
  let f = Fixture()
  // A cough. Every end has its final, or the phrase after it would take this one's place.
  f.stream.receive(first + end)
  f.requests[0].update(.partial("guess"))
  f.requests[0].update(.failure("no_speech"))
  precondition(f.output == [["final": ""]] && f.result.isEmpty)
}

do {
  let f = Fixture()
  f.stream.receive(first + end + second)
  let request = f.requests[0]
  request.update(.failure("on_device_unavailable"))
  request.update(.final("must not be emitted"))
  f.stream.receive(second)
  precondition(f.requests.count == 1 && request.cancelled)
  precondition(f.output.isEmpty && f.result == ["on_device_unavailable"])
}

do {
  let f = Fixture()
  // Closing the pipe in the middle of a phrase asks for nothing.
  f.stream.receive(first)
  f.stream.endInput()
  precondition(f.requests[0].cancelled && f.output.isEmpty && f.result == ["ok"])
}

for broken in [first.prefix(100), first + Data([0x12]), Data([1, 0, 0, 0, 9]), Data([255, 255, 255, 127])] {
  let f = Fixture()
  f.stream.receive(broken)
  f.stream.endInput()
  precondition(f.output.isEmpty && f.result == ["invalid_audio"])
}

do {
  let f = Fixture()
  f.stream.receive(first)
  f.requests[0].update(.final(String(repeating: "a", count: 8001)))
  precondition(f.output.isEmpty && f.requests[0].cancelled && f.result == ["phrase_too_long"])
}
print("Synthetic speech stream checks passed")
