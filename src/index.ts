/** Everything voice-engines gives a Node host. A browser can import `voice-engines/text` on its own. */
export { WorkerError, type Log, type WorkerFailure } from "./line-worker.ts";
export { dataDir } from "./files.ts";
export { Recognizer, RATE, type Heard, type HearOptions, type Segment, type Word } from "./recognizer.ts";
export { Ultra, ULTRA_LANGUAGES } from "./ultra.ts";
export { Whisper } from "./whisper.ts";
export { Kokoro, KOKORO_VERSION, type Speech } from "./kokoro.ts";
export { Chatterbox, CHATTERBOX_VERSION, CHATTERBOX_VOICES, type ChatterboxSpeech, type ChatterboxVoice } from "./chatterbox.ts";
export { pcmOf } from "./speaker.ts";
export { installListener, Listener, type ListenerOptions } from "./listener.ts";
export { type GateEvents, type GateOptions } from "./gate.ts";
export { type CleanAudio } from "./other-voices.ts";
export { hasWords, placeName, pronounce, spokenProse } from "./text.ts";
