/**
 * A text to speech model in a worker process (workers/speaking.py), which Kokoro and Chatterbox each are.
 *
 * One piece is made at a time. The silence the model leaves around each piece is cut to a natural pause, so pieces
 * played back to back sound like one reading. Queueing, caching and which piece matters most are the host's to decide.
 */
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WORKERS } from "./files.ts";
import { LineWorker, WorkerError, type Log } from "./line-worker.ts";

/** How long a piece may take, and how much longer for each of its characters. A long text in digits is the slowest. */
const PIECE_MS = 120_000;
const CHARACTER_MS = 100;

export abstract class Speaker<Speech extends { text: string; voice: string }> {
  private readonly name: string;
  private readonly worker: LineWorker;
  /** Settles once everything asked for so far is done, so a piece's time starts when its turn comes. */
  private turn: Promise<unknown> = Promise.resolve();
  /** Replaced, with a reason, to reject everything waiting for its turn, which would only start the model again. */
  private queue: { rejected?: WorkerError } = {};

  /** Runs [script], in the workers folder, on [python] with [args]. [name] is for errors and the log. */
  protected constructor(name: string, { python, script, args, log, idleMs = 10 * 60_000 }: {
    python: string; script: string; args: string[]; log?: Log; idleMs?: number;
  }) {
    this.name = name;
    this.worker = new LineWorker({
      name,
      spawn: () => spawn(python, ["-IB", join(WORKERS, script), ...args]),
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
  async speakTo(path: string, speech: Speech): Promise<void> {
    const queue = this.queue;
    const done = this.turn.then(async () => {
      if (queue.rejected) throw queue.rejected;
      try {
        await this.worker.warm();
      } catch (error) {
        // It would fail the same way for each of them, one load after another.
        if (queue === this.queue) this.reject(error as WorkerError);
        throw error;
      }
      // A stop lets a load finish if it's nearly done, and speaking now would load the model again.
      if (queue.rejected) throw queue.rejected;
      await this.worker.ask({ ...speech, path }, PIECE_MS + speech.text.length * CHARACTER_MS);
    });
    this.turn = done.catch(() => {});
    await done;
  }

  /** Rejects everything waiting for its turn. What's asked for next starts afresh. */
  private reject(why: WorkerError) {
    this.queue.rejected = why;
    this.queue = {};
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

  /** Lets go of the model once it has said the piece it's on, for up to two seconds. Pieces still waiting are rejected. */
  stop(): Promise<void> {
    this.reject(new WorkerError("stopped", `${this.name} was stopped.`));
    return this.worker.stop();
  }

  killNow(): void {
    this.reject(new WorkerError("stopped", `${this.name} was stopped.`));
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
