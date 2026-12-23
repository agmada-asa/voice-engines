/** Text to speech with Kokoro (workers/kokoro_worker.py): on the GPU on an Apple silicon Mac, on the CPU elsewhere. */
import { join } from "node:path";
import { dataDir } from "./files.ts";
import type { Log } from "./line-worker.ts";
import { Speaker } from "./speaker.ts";

/** Changes when the same text and voice would come out differently, so a host's cached speech isn't reused. */
export const KOKORO_VERSION = 1;

/** Something for Kokoro to say. */
export interface Speech {
  text: string;
  /** A Kokoro voice id, such as "af_heart". Voices starting with "b" are British and get British pronunciations. */
  voice: string;
  /** 1 by default. */
  speed?: number;
}

export class Kokoro extends Speaker<Speech> {
  /**
   * [python] is an interpreter with requirements.txt installed. [dir] holds the CPU engine's model files, and gets them
   * the first time they're needed. [voice] is the one to warm up in.
   */
  constructor({ python, dir = join(dataDir(), "kokoro"), voice = "af_heart", threads = 2, log, idleMs }: {
    python: string; dir?: string; voice?: string; threads?: number; log?: Log; idleMs?: number;
  }) {
    super("Kokoro", { python, script: "kokoro_worker.py", args: [dir, voice, String(threads)], log, idleMs });
  }
}
