// ultra-worker: Parakeet Ultra on this Mac's Neural Engine, kept loaded between requests.
//
// src/ultra.ts starts one process and exchanges one JSON object per line, much as it does with
// whisper_worker.py. A request has an "id" and the "path" of a file of raw 16 kHz, 16-bit mono samples;
// "segments": true asks for timings, and "language": "en" keeps the words in that language's alphabet. A reply has the
// "id", "text", "confidence" (0 to 1), "language" when it was given or there are enough words to tell, and "segments"
// when asked; or the "id" and an "error". Every request starts from a fresh decoder state, so nothing said in one can
// leak into the next. The first line out is {"ready": true}, once the model is loaded and has run once. The worker
// exits when its input closes.
//
// Usage: ultra-worker <model directory>
import FluidAudio
import Foundation
import NaturalLanguage

/// One line from the host.
struct Request: Decodable {
    let id: String
    let path: String
    let segments: Bool?
    let language: String?
}

/// A word and when it was said, in seconds. `text` has a leading space, as Whisper's words do.
struct Word: Encodable {
    let start: Double
    let end: Double
    let text: String
}

/// A sentence or so of speech, with its words.
struct Segment: Encodable {
    let start: Double
    let end: Double
    let text: String
    let words: [Word]
}

/// One line to the host.
struct Reply: Encodable {
    var id: String?
    var ready: Bool?
    var text: String?
    var language: String?
    var confidence: Float?
    var segments: [Segment]?
    var error: String?
}

/// Writes one reply as a line of JSON.
func send(_ reply: Reply) {
    guard var line = try? JSONEncoder().encode(reply) else { return }
    line.append(10)
    FileHandle.standardOutput.write(line)
}

/// The samples in `request`'s file as 16 kHz mono floats.
func samples(_ request: Request) throws -> [Float] {
    let data = try Data(contentsOf: URL(fileURLWithPath: request.path))
    return data.withUnsafeBytes { raw in
        (0..<raw.count / 2).map { Float(Int16(littleEndian: raw.loadUnaligned(fromByteOffset: $0 * 2, as: Int16.self))) / 32768 }
    }
}

/// `words` cut into segments after a sentence's end, a pause of a second, or 40 words, as Whisper's are.
func sentences(_ words: [WordTiming]) -> [Segment] {
    var segments: [Segment] = []
    var open: [Word] = []

    /// Closes the segment being gathered, if there is one.
    func close() {
        guard let first = open.first, let last = open.last else { return }
        let text = open.map(\.text).joined().trimmingCharacters(in: .whitespaces)
        segments.append(Segment(start: first.start, end: last.end, text: text, words: open))
        open = []
    }
    for word in words {
        if let last = open.last, word.startTime - last.end > 1 { close() }
        open.append(Word(start: word.startTime, end: word.endTime, text: " " + word.word))
        if open.count >= 40 || word.word.last.map({ ".?!".contains($0) }) == true { close() }
    }
    close()
    return segments
}

/// The language `text` is in, from its words, or nil when there are too few to be sure.
func language(of text: String) -> String? {
    guard text.split(separator: " ").count >= 5 else { return nil }
    let recognizer = NLLanguageRecognizer()
    recognizer.processString(text)
    guard let (language, chance) = recognizer.languageHypotheses(withMaximum: 1).first, chance > 0.9 else { return nil }
    return language.rawValue
}

guard CommandLine.arguments.count == 2 else {
    FileHandle.standardError.write(Data("usage: ultra-worker <model directory>\n".utf8))
    exit(2)
}
let manager = AsrManager(config: .default)
try await manager.loadModels(
    AsrModels.loadLocal(from: URL(fileURLWithPath: CommandLine.arguments[1]), version: .ultra))
let layers = await manager.decoderLayerCount

/// The words in `audio`, padded with silence to the second the model needs to run at all.
@MainActor func hear(_ audio: [Float], language: String? = nil) async throws -> ASRResult {
    var state = TdtDecoderState.make(decoderLayers: layers)
    let padded = audio.count < 16_000 ? audio + [Float](repeating: 0, count: 16_000 - audio.count) : audio
    return try await manager.transcribe(padded, decoderState: &state, language: language.flatMap(Language.init(rawValue:)))
}

// The first pass sets the Neural Engine up; it shouldn't be somebody's first words.
_ = try await hear([Float](repeating: 0, count: 16_000))
send(Reply(ready: true))

while let line = readLine() {
    guard let request = try? JSONDecoder().decode(Request.self, from: Data(line.utf8)) else { continue }
    do {
        let result = try await hear(samples(request), language: request.language)
        let segments = request.segments == true ? sentences(buildWordTimings(from: result.tokenTimings ?? [])) : nil
        let text = result.text.trimmingCharacters(in: .whitespacesAndNewlines)
        send(Reply(
            id: request.id, text: text, language: request.language ?? language(of: text), confidence: result.confidence,
            segments: segments))
    } catch {  // One bad recording mustn't stop the worker.
        send(Reply(id: request.id, error: String(describing: error)))
    }
}
