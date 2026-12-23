/**
 * Listening to one conversation or dictation: who's speaking, and when they've finished.
 *
 * Starts a listening worker (workers/ears_worker.py: Silero VAD, Smart Turn and the echo check) and passes its events
 * through a SpeechGate, so a host only hears what the caller did. For the echo check to work the host also passes on
 * the reply's audio: `reply` as each piece is made, `playing` when the client starts it and `quiet` when the client
 * stops early.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { dataDir, download, WORKERS } from "./files.ts";
import { SpeechGate, type EarsEvent, type GateEvents, type GateOptions } from "./gate.ts";
import { WorkerError, type Log } from "./line-worker.ts";
import type { CleanAudio } from "./other-voices.ts";
import { RATE } from "./recognizer.ts";
import { ReplyWords } from "./reply-words.ts";

/** The models it listens with, downloaded once: about 11 MB. */
const MODELS = [
  ["silero_vad.onnx", "https://raw.githubusercontent.com/snakers4/silero-vad/master/src/silero_vad/data/silero_vad.onnx"],
  ["smart-turn-v3.2-cpu.onnx", "https://huggingface.co/pipecat-ai/smart-turn-v3/resolve/main/smart-turn-v3.2-cpu.onnx"],
];

/** Downloads the listening models into [dir] if they aren't there. Rejects if one can't be fetched. */
export async function installListener(dir = join(dataDir(), "listening")): Promise<string> {
  for (const [name, url] of MODELS) if (!existsSync(join(dir, name))) await download(url, join(dir, name));
  return dir;
}

export interface ListenerOptions extends GateOptions {
  /** An interpreter with requirements.txt installed. */
  python: string;
  /** Where the listening models are (see installListener). */
  dir?: string;
  on: GateEvents & {
    /** The models are loaded. Audio passed in earlier is kept and heard. */
    ready(): void;
    /** It stopped by itself, and hears nothing more. */
    failed(error: Error): void;
    /** What Smart Turn made of a pause, for a host's diagnostics. */
    judged?(event: { p: number; ms: number; silenceMs: number }): void;
  };
  log?: Log;
}

export class Listener {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly gate: SpeechGate;
  private closed = false;
  /** Turns ended so far. The worker stamps its events with it, so one already on its way about an old turn is dropped. */
  private turns = 0;
  private stderr = "";
  private readonly words = new ReplyWords();
  /** Samples of mic audio so far. */
  private samples = 0;

  constructor({ python, dir = join(dataDir(), "listening"), on, log = () => {}, ...gate }: ListenerOptions) {
    this.gate = new SpeechGate(on, gate);
    this.child = spawn(python, ["-IB", join(WORKERS, "ears_worker.py"), dir]);
    const failed = (error: Error) => {
      if (this.closed) return;
      log(`${error.message}${this.stderr ? ` ${this.stderr.trim().split("\n").at(-1)}` : ""}`);
      this.close();
      on.failed(error);
    };
    this.child.on("error", (error: NodeJS.ErrnoException) => failed(new WorkerError(error.code === "ENOENT" ? "missing" : "stopped", `Listening couldn't start: ${error.message}`)));
    this.child.on("exit", (code, signal) => failed(new WorkerError("stopped", `Listening stopped (${signal ?? code ?? "unknown"}).`)));
    this.child.stdin.on("error", () => {});
    this.child.stderr.on("data", (chunk: Buffer) => (this.stderr = `${this.stderr}${chunk}`.slice(-4_000)));
    createInterface({ input: this.child.stdout }).on("line", (line) => {
      if (this.closed) return;
      let event: EarsEvent & { ready?: boolean };
      try {
        event = JSON.parse(line) as EarsEvent & { ready?: boolean };
      } catch {
        return;
      }
      if (event.ready) return on.ready();
      if ((event.turn ?? 0) !== this.turns) return;
      if (event.event === "turn") on.judged?.({ p: event.p ?? 0, ms: event.ms ?? 0, silenceMs: event.silence_ms ?? 0 });
      this.gate.heard(event);
    });
  }

  /** Mic audio: raw 16 kHz, 16-bit mono, in order. */
  audio(pcm: Buffer): void {
    this.samples += pcm.length / 2;
    this.gate.audio(pcm.length);
    this.send({ pcm: pcm.toString("base64") });
  }

  /** The turn was taken or dropped: forget it and listen afresh. */
  endTurn(): void {
    this.gate.endTurn();
    this.send({ end: true, id: ++this.turns });
  }

  /** The turn's [audio], starting at mic sample [from], with the reply's echo silenced where it's apart from the words. */
  clean(audio: Buffer, from: number): CleanAudio {
    return this.gate.clean(audio, from);
  }

  /** Piece [id] of the reply will say [text]. Pass it as soon as it's known, for `echoed`. */
  says(id: number, text: string): void {
    this.words.says(id, text);
  }

  /**
   * Whether [heard], written down from audio starting at mic sample [from], is only the reply coming back. For echo
   * too damaged to tell by its sound, as when playback has just started. Needs `says` and `playing`.
   */
  echoed(heard: string, from: number): boolean {
    return this.words.heard(heard, from / RATE, this.samples / RATE);
  }

  /** Piece [id] of the reply, before it plays: raw 24 kHz, 16-bit mono. Ids go up through the conversation. */
  reply(id: number, pcm: Buffer): void {
    this.words.lasts(id, pcm.length / 2 / 24_000);
    this.send({ reply: pcm.toString("base64"), id });
  }

  /**
   * The client started playing piece [id] now. Call it as soon as the client says so, even before the piece's
   * `reply`: the audio is lined up from here when it comes, and speech meanwhile waits for it (up to 2 s).
   */
  playing(id: number): void {
    this.words.playing(id, this.samples / RATE);
    this.send({ playing: id });
  }

  /** The client stopped playing the reply before its end. */
  quiet(): void {
    this.words.quiet(this.samples / RATE);
    this.send({ quiet: true });
  }

  /** Stops listening. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.gate.endTurn();
    this.child.kill("SIGKILL");
  }

  private send(message: object): void {
    if (!this.closed && this.child.stdin.writable) this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }
}
