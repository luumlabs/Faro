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

func pcm(_ sample: Int16, frames: Int) -> Data {
  let samples = [Int16](repeating: sample.littleEndian, count: frames * 320)
  return samples.withUnsafeBytes { Data($0) }
}

let pause = pcm(0, frames: 26)
let first = pcm(810, frames: 7)
let second = pcm(-630, frames: 6)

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
  f.stream.receive(pcm(0, frames: 50) + pcm(2500, frames: 1) + pause)
  precondition(f.requests.isEmpty)
  f.stream.endInput()
  precondition(f.result == ["ok"])
}

do {
  let f = Fixture()
  // Arbitrary byte boundaries, including a split Int16 and a split frame.
  f.stream.receive(first.prefix(1))
  f.stream.receive(first.dropFirst().prefix(2068))
  precondition(f.requests.isEmpty)
  f.stream.receive(first.dropFirst(2069))
  precondition(f.requests.count == 1)
  let a = f.requests[0]
  precondition(a.samples == [Int16](repeating: 810, count: 7 * 320))
  a.update(.partial("hola"))
  a.update(.partial("hola"))
  a.update(.partial("hola Faro"))
  precondition(f.output == [["partial": "hola"], ["partial": "hola Faro"]])
  f.stream.receive(pause.dropLast())
  precondition(a.ends == 0)
  f.stream.receive(pause.suffix(1) + second + pause)
  f.stream.endInput()
  precondition(a.ends == 1 && f.requests.count == 1 && f.result.isEmpty)
  a.update(.final(" ¡Hola, Faro! "))
  precondition(f.requests.count == 2 && f.output.last == ["final": "¡Hola, Faro!"])
  let b = f.requests[1]
  precondition(b.ends == 1 && b.samples.filter { $0 != 0 } == [Int16](repeating: -630, count: 6 * 320))
  a.update(.final("late duplicate"))
  a.update(.failure("late error"))
  b.update(.final("Otra frase"))
  b.update(.partial("late guess"))
  precondition(f.result == ["ok"])
  precondition(f.output.compactMap { $0["final"] } == ["¡Hola, Faro!", "Otra frase"])
}

do {
  let f = Fixture()
  // A framework final can precede the pause. The next phrase starts with fresh audio.
  f.stream.receive(first)
  f.requests[0].update(.final("Primera"))
  f.stream.receive(second)
  f.stream.endInput()
  precondition(f.requests[1].ends == 1)
  f.requests[1].update(.partial("guess"))
  f.requests[1].update(.failure("no_speech"))
  precondition(f.output == [["final": "Primera"], ["partial": "guess"], ["final": ""]])
  precondition(f.result == ["ok"])
}

do {
  let f = Fixture()
  f.stream.receive(first + pause + second)
  let request = f.requests[0]
  request.update(.partial("guess"))
  request.update(.failure("on_device_unavailable"))
  request.update(.final("must not be emitted"))
  f.stream.receive(second)
  precondition(f.requests.count == 1 && request.cancelled)
  precondition(f.output == [["partial": "guess"]] && f.result == ["on_device_unavailable"])
}

do {
  let f = Fixture()
  f.stream.receive(first + pause)
  f.stream.receive(pcm(0, frames: 201))
  precondition(f.requests[0].cancelled && f.result == ["timeout"])
}

do {
  let f = Fixture()
  f.stream.receive(first + Data([0x12]))
  f.stream.endInput()
  precondition(f.output.isEmpty && f.result == ["invalid_audio"])
}

do {
  let f = Fixture()
  for _ in 0..<45 { f.stream.receive(pcm(750, frames: 50)) }
  precondition(f.output.isEmpty && f.requests[0].ends == 1 && f.result.isEmpty)
  f.stream.receive(second + pause)
  f.requests[0].update(.final("Revisa el texto"))
  f.requests[0].update(.final("late duplicate"))
  f.requests[1].update(.partial("antes"))
  f.requests[1].update(.final("antes de enviarlo"))
  precondition(f.output == [
    ["partial": "Revisa el texto"], ["partial": "Revisa el texto antes"],
    ["final": "Revisa el texto antes de enviarlo"]
  ])
  f.stream.endInput()
  precondition(f.result == ["ok"])
}

do {
  let f = Fixture()
  for _ in 0..<30 { f.stream.receive(pcm(750, frames: 50)) }
  f.stream.receive(pause)
  precondition(f.requests[0].ends == 1)
  f.requests[0].update(.final("Terminé"))
  precondition(f.output.compactMap { $0["final"] } == ["Terminé"])
  f.stream.receive(first + pause)
  f.requests[1].update(.final("Otra indicación"))
  precondition(f.output.last == ["final": "Otra indicación"])
}

do {
  let f = Fixture()
  f.stream.receive(first)
  f.requests[0].update(.final(String(repeating: "a", count: 8001)))
  precondition(f.output.isEmpty && f.requests[0].cancelled && f.result == ["phrase_too_long"])
}
print("Synthetic speech stream checks passed")
