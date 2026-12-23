/**
 * Speech to text: Parakeet Ultra first, with Whisper checking what it isn't sure of.
 *
 * Ultra writes a sentence in about 0.05 s where Whisper takes 0.7 s. Whisper takes over while Ultra is still being
 * installed, when it fails, for languages it doesn't know, and when it doubts its own words, which is mostly unusual
 * names. Audio is written to a private temporary file for the worker and removed as soon as it has been read.
 */
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Log } from "./line-worker.ts";
import { hasWords } from "./text.ts";
import { Ultra, ULTRA_LANGUAGES } from "./ultra.ts";
import { Whisper } from "./whisper.ts";

/** A word and when it was said, in seconds. `text` has a leading space. */
export interface Word {
  start: number;
  end: number;
  text: string;
}

/** A sentence or so of speech and when it was said, in seconds. */
export interface Segment {
  start: number;
  end: number;
  text: string;
  words?: Word[];
}

/** What was heard. */
export interface Heard {
  text: string;
  language?: string;
  segments?: Segment[];
}

/** How to hear a recording. */
export interface HearOptions {
  /** What to expect, for Whisper: names, terms, and what was said just before. */
  prompt?: string;
  /** The language spoken, as an ISO 639-1 code, when it's known. */
  language?: string;
  /** Whether sentence and word times are wanted. */
  segments?: boolean;
  /** One Whisper pass with no retries, for a live conversation, where a late answer is worse than a doubtful one. */
  fast?: boolean;
}

/** Raw 16 kHz audio. */
export const RATE = 16_000;
const BYTES_PER_SECOND = RATE * 2;

/**
 * How sure Ultra has to be of its words to use them as they are. On clips with known wording, sending what's below this
 * to Whisper got back some of the names Ultra misspells, and cost one clear request in twenty its speed.
 */
const SURE = 0.85;
/** How sure it has to be of a lone everyday word: it's modest about those, and right. */
const SURE_WORD = 0.6;
/** Below this a caption isn't worth showing: it's mostly noise. */
const SURE_CAPTION = 0.5;
/**
 * What people say on its own. With one word to go on, Ultra can take English for another language: a lone "no" came
 * back as "ne" and "nie", with more confidence than plenty of right answers. So a word on its own that isn't one of
 * these gets a second opinion however sure Ultra is.
 */
const EVERYDAY = new Set((
  "stop wait pause cancel resume continue play go next back again done undo yes yeah yep yup no nope okay ok sure right left up down " +
  "on off open close please thanks hello hi hey what why how when where who bye perfect exactly correct great good cool nice"
).split(" "));
/** Longest to wait for Ultra to load when speech is already waiting. */
const ULTRA_LOAD_MS = 1_500;

/**
 * Whether Ultra's reply needs Whisper's opinion: nothing heard where there was speech, words it isn't sure of, or a
 * lone word that isn't an everyday one, which is only judged when [language] is English or not known.
 */
export function doubtful(reply: { text: string; confidence: number }, language?: string): boolean {
  const words = reply.text.toLowerCase().match(/[\p{L}\p{N}'’]+/gu) ?? [];
  const [first] = words;
  if (first === undefined) return true;
  if (words.length > 1 || (language && language !== "en")) return reply.confidence < SURE;
  return !EVERYDAY.has(first) || reply.confidence < SURE_WORD;
}

/** The parts of Ultra and Whisper a Recognizer uses, so tests can pass their own. */
export type UltraLike = Pick<Ultra, "loaded" | "install" | "warm" | "hear" | "stop" | "killNow">;
export type WhisperLike = Pick<Whisper, "warm" | "hear" | "stop" | "killNow">;

export class Recognizer {
  private readonly ultra: UltraLike;
  private readonly whisper: WhisperLike;
  private readonly log: Log;

  /** [python] is an interpreter with requirements.txt installed. */
  constructor({ python, log = () => {}, ultra, whisper }: { python: string; log?: Log; ultra?: UltraLike; whisper?: WhisperLike }) {
    this.log = log;
    this.ultra = ultra ?? new Ultra({ log });
    this.whisper = whisper ?? new Whisper({ python, log });
  }

  /** Whether this machine can turn speech into text. */
  static get supported(): boolean {
    return Ultra.supported;
  }

  /** Whether words come fast enough to caption speech as it's said (see `caption`). */
  get live(): boolean {
    return this.ultra.loaded;
  }

  /**
   * Gets ready to hear speech, and resolves once something is. Whisper loads too for a [call], where a doubtful "stop"
   * can't wait seconds for it. Rejects if neither can be loaded. The first time, Ultra is installed in the background
   * and Whisper does everything until it's there.
   */
  async warm(call = false): Promise<void> {
    const ultra = await this.ultra.warm(ULTRA_LOAD_MS);
    if (!ultra) void this.ultra.install().then((installed) => (installed ? this.ultra.warm() : false));
    const whisper = !ultra || call ? this.whisper.warm() : undefined;
    if (!ultra) return whisper;
    whisper?.catch((error: unknown) => this.log(`no Whisper: ${error instanceof Error ? error.message : String(error)}`));
  }

  /** Writes down [pcm], raw 16 kHz, 16-bit mono. Rejects only if both recognisers fail. */
  transcribe(pcm: Uint8Array, options: HearOptions = {}): Promise<Heard> {
    return this.onDisk(pcm, async (path) => {
      if (!options.language || ULTRA_LANGUAGES.has(options.language)) {
        let why: string;
        try {
          // It hears over 40 s of audio a second, so this only passes when it's stuck.
          const reply = await this.ultra.hear(path, options, 3_000 + (pcm.byteLength / BYTES_PER_SECOND) * 100, ULTRA_LOAD_MS);
          if (!doubtful(reply, options.language)) return { text: reply.text, language: reply.language ?? options.language, segments: reply.segments };
          why = hasWords(reply.text) ? `it was only ${Math.round(reply.confidence * 100)}% sure` : "it heard no words";
        } catch (error) {
          why = error instanceof Error ? error.message : String(error);
        }
        // Never the words: this goes in the host's log.
        this.log(`Whisper is writing this instead of Parakeet Ultra: ${why}`);
      }
      return this.whisper.hear(path, options, 120_000 + (pcm.byteLength / (1024 * 1024)) * 60_000);
    });
  }

  /**
   * The words in [pcm] so far, to show while someone's still talking and to tell words from noise. Ultra only, with
   * no second opinion, so it's quick; undefined when Ultra isn't loaded, and empty when there's nothing worth showing.
   */
  async caption(pcm: Uint8Array): Promise<string | undefined> {
    if (!this.ultra.loaded) return undefined;
    return this.onDisk(pcm, async (path) => {
      const reply = await this.ultra.hear(path, {}, 3_000, 0).catch(() => undefined);
      return reply && (reply.confidence >= SURE_CAPTION ? reply.text : "");
    });
  }

  async stop(): Promise<void> {
    await Promise.all([this.ultra.stop(), this.whisper.stop()]);
  }

  /** Kills the models' processes at once, for when the host itself is exiting. */
  killNow(): void {
    this.ultra.killNow();
    this.whisper.killNow();
  }

  /** Runs [use] with [pcm] in a private temporary file, which goes afterwards. */
  private async onDisk<T>(pcm: Uint8Array, use: (path: string) => Promise<T>): Promise<T> {
    const folder = await mkdtemp(join(tmpdir(), "voice-engines-"));
    try {
      const path = join(folder, `${randomUUID()}.pcm`);
      await writeFile(path, pcm, { mode: 0o600 });
      return await use(path);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  }
}
