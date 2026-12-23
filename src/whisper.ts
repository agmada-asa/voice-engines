/**
 * Whisper large-v3-turbo on an Apple silicon GPU (workers/whisper_worker.py). Slower than Parakeet Ultra, but better
 * with unusual names, it knows about a hundred languages, and it can be told what to expect. Its model, about 1.6 GB,
 * downloads the first time.
 */
import { spawn } from "node:child_process";
import { join } from "node:path";
import { WORKERS } from "./files.ts";
import { LineWorker, type Log } from "./line-worker.ts";
import type { Heard, HearOptions, Segment } from "./recognizer.ts";

/** Loading takes seconds; the first time, a 1.6 GB download too. */
const LOAD_MS = 20 * 60_000;
/** A worker that answered this recently has its model in memory: warming it again would only queue ahead of real audio. */
const HOT_MS = 2 * 60_000;

export class Whisper {
  private readonly worker: LineWorker;
  private answeredAt = 0;

  /** [python] is an interpreter with requirements.txt installed. [model] is a Hugging Face repo of MLX Whisper weights. */
  constructor({ python, model, log, idleMs = 10 * 60_000 }: { python: string; model?: string; log?: Log; idleMs?: number }) {
    this.worker = new LineWorker({
      name: "Whisper",
      spawn: () => spawn(python, ["-IB", join(WORKERS, "whisper_worker.py")], {
        env: { ...process.env, TOKENIZERS_PARALLELISM: "false", ...(model ? { VOICE_ENGINES_WHISPER_MODEL: model } : {}) },
      }),
      loadMs: LOAD_MS,
      idleMs,
      log,
    });
  }

  get loaded(): boolean {
    return this.worker.loaded;
  }

  /** Loads the model, or reads its weights back into memory if it has sat idle. Rejects if it can't be loaded. */
  async warm(): Promise<void> {
    if (this.worker.loaded && !this.worker.busy && Date.now() - this.answeredAt > HOT_MS) {
      await this.worker.ask({ warm: true }, 60_000);
      this.answeredAt = Date.now();
      return;
    }
    await this.worker.warm();
  }

  /** What was said in the raw 16 kHz, 16-bit mono samples at [path]. Rejects with a WorkerError if it can't say. */
  async hear(path: string, { segments, language, prompt, fast }: HearOptions, ms: number): Promise<Heard> {
    const reply = await this.worker.ask({ path, pcm: true, segments, language, prompt, fast }, ms);
    this.answeredAt = Date.now();
    return { text: String(reply.text ?? ""), language: reply.language as string | undefined, segments: reply.segments as Segment[] | undefined };
  }

  stop(): Promise<void> {
    return this.worker.stop();
  }

  killNow(): void {
    this.worker.killNow();
  }
}
