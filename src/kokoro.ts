/**
 * Text to speech with Kokoro (workers/kokoro_worker.py): on the GPU on an Apple silicon Mac, on the CPU elsewhere.
 *
 * One piece is made at a time. The silence Kokoro leaves around each piece is cut to a natural pause, so pieces played
 * back to back sound like one reading. Queueing, caching and which piece matters most are the host's to decide.
 */
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dataDir, WORKERS } from "./files.ts";
import { LineWorker, type Log } from "./line-worker.ts";

/** Changes when the same text and voice would come out differently, so a host's cached speech isn't reused. */
export const KOKORO_VERSION = 1;

/** Something to say. */
export interface Speech {
  text: string;
  /** A Kokoro voice id, such as "af_heart". Voices starting with "b" are British and get British pronunciations. */
  voice: string;
  /** 1 by default. */
  speed?: number;
}

export class Kokoro {
  private readonly worker: LineWorker;

  /**
   * [python] is an interpreter with requirements.txt installed. [dir] holds the CPU engine's model files, and gets them
   * the first time they're needed. [voice] is the one to warm up in.
   */
  constructor({ python, dir = join(dataDir(), "kokoro"), voice = "af_heart", threads = 2, log, idleMs = 10 * 60_000 }: {
    python: string; dir?: string; voice?: string; threads?: number; log?: Log; idleMs?: number;
  }) {
    this.worker = new LineWorker({
      name: "Kokoro",
      spawn: () => spawn(python, ["-IB", join(WORKERS, "kokoro_worker.py"), dir, voice, String(threads)]),
      // Loading takes seconds; the first time, a download too.
      loadMs: 10 * 60_000,
      idleMs,
      log,
    });
  }

  get loaded(): boolean {
    return this.worker.loaded;
  }

  /** Loads the model. Rejects with a WorkerError if it can't be. */
  warm(): Promise<void> {
    return this.worker.warm();
  }

  /** Speaks into [path], an absolute path, as a 24 kHz, 16-bit mono WAV. Rejects with a WorkerError if it can't. */
  async speakTo(path: string, { text, voice, speed = 1 }: Speech): Promise<void> {
    await this.worker.ask({ text, voice, speed, path }, 120_000);
  }

  /** The speech as a 24 kHz, 16-bit mono WAV. */
  async speak(speech: Speech): Promise<Buffer> {
    const folder = await mkdtemp(join(tmpdir(), "voice-engines-"));
    try {
      const path = join(folder, "speech.wav");
      await this.speakTo(path, speech);
      return await readFile(path);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  }

  stop(): Promise<void> {
    return this.worker.stop();
  }

  killNow(): void {
    this.worker.killNow();
  }
}

/** The samples in a WAV file: the body of its `data` chunk. Throws if there isn't one. */
export function pcmOf(wav: Buffer): Buffer {
  // RIFF header (12 bytes), then chunks of a 4-byte id, a little-endian length and the body.
  for (let at = 12; at + 8 <= wav.length; ) {
    const size = wav.readUInt32LE(at + 4);
    if (wav.toString("ascii", at, at + 4) === "data") return wav.subarray(at + 8, at + 8 + size);
    at += 8 + size + (size % 2);
  }
  throw new Error("There's no audio in that WAV.");
}
