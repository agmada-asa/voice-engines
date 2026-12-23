/**
 * Text to speech with Chatterbox Turbo (workers/chatterbox_worker.py), on the GPU of an Apple silicon Mac.
 *
 * It sounds more like a person than Kokoro and takes about five times as long. It doesn't say a line the same way twice.
 */
import type { Log } from "./line-worker.ts";
import { Speaker } from "./speaker.ts";

/** Changes when a voice would sound noticeably different, so a host's cached speech isn't reused. */
export const CHATTERBOX_VERSION = 1;

/** Chatterbox's voices, each a file in workers/voices: a young English man, and an American man in his fifties. */
export const CHATTERBOX_VOICES = ["young", "american"] as const;

export type ChatterboxVoice = (typeof CHATTERBOX_VOICES)[number];

/** Something for Chatterbox to say. */
export interface ChatterboxSpeech {
  text: string;
  voice: ChatterboxVoice;
}

export class Chatterbox extends Speaker<ChatterboxSpeech> {
  /** Whether it works on this machine: only on an Apple silicon Mac. */
  static get supported(): boolean {
    return process.platform === "darwin" && process.arch === "arm64";
  }

  /** [python] is an interpreter with requirements.txt installed. [voice] is the one to warm up in. */
  constructor({ python, voice = "young", log, idleMs }: { python: string; voice?: ChatterboxVoice; log?: Log; idleMs?: number }) {
    super("Chatterbox", { python, script: "chatterbox_worker.py", args: [voice], log, idleMs });
  }
}
