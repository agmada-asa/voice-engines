/**
 * Deciding what the listening worker's events mean for a conversation.
 *
 * The worker reports speech the moment it hears it, and a little later, while a reply plays or has just played,
 * whether that speech was only the reply coming back through the mic. This holds speech that is waiting for that
 * verdict, so an echo never stops a reply, holds a turn open or becomes one, then passes on only what the caller did.
 */
import { OtherVoices, type CleanAudio } from "./other-voices.ts";
import { RATE } from "./recognizer.ts";

/** One line from the listening worker (see workers/ears_worker.py). Times are in seconds of mic audio. */
export interface EarsEvent {
  event: "speech" | "resume" | "pause" | "turn" | "voice" | "partner";
  at?: number;
  /** On speech, null until a verdict on whose it is, and absent when there won't be one. */
  voice?: "caller" | "other" | "unsure" | null;
  /** How well the speech matched the reply's own audio, when that's what was judged. */
  echo?: number;
  /** How well it matched the caller's voice; null when it was too short to judge. */
  sim?: number | null;
  /** Speech that isn't the caller's began here, */
  from?: number;
  /** or ended here. */
  until?: number;
  /** Dated from where speech hidden under an echo began, not from when it showed. */
  afterMask?: boolean;
  /** Smart Turn's chance that the turn is over. */
  p?: number;
  /** What Smart Turn took, in milliseconds. */
  ms?: number;
  silence_ms?: number;
  known?: boolean;
  /** The last turn the worker had been told was over. */
  turn?: number;
}

/** What a host hears about, all of it the caller's own. */
export interface GateEvents {
  /** They started or carried on speaking, [at] seconds into the mic's audio and at [since] by the clock. */
  speech(at: number, since: number): void;
  /** They stopped, perhaps only for breath: a good time to start writing down what they've said. */
  pause(): void;
  /** Their turn is over. Take it, and call endTurn. */
  over(): void;
  /** What was heard wasn't the caller. Forget its audio, and call endTurn. */
  aside(): void;
}

/** When a turn counts as over. */
export interface GateOptions {
  /** Smart Turn's chance at or above which it is. */
  threshold?: number;
  /** Silence after which it is whatever Smart Turn says. The worker asks at 200 ms and every 400 ms after. */
  maxSilenceMs?: number;
  /** Longest speech waits for a verdict before it counts as the caller's. */
  waitMs?: number;
}

/** Speech waiting for a verdict: when it began, and when it stopped if it already has. */
interface Held {
  at: number;
  since: number;
  ended?: number;
  timer: NodeJS.Timeout;
}

export class SpeechGate {
  private readonly on: GateEvents;
  private readonly options: Required<GateOptions>;
  private readonly others = new OtherVoices();
  private held?: Held;
  /** Everything heard this turn has been someone or something else. */
  private asideOnly = false;
  private paused = false;
  /** Samples of mic audio so far. */
  private samples = 0;

  constructor(on: GateEvents, options: GateOptions = {}) {
    this.on = on;
    this.options = { threshold: options.threshold ?? 0.5, maxSilenceMs: options.maxSilenceMs ?? 1400, waitMs: options.waitMs ?? 900 };
  }

  /** Counts [bytes] of 16-bit mic audio, passed to the worker too. */
  audio(bytes: number): void {
    this.samples += bytes / 2;
  }

  /** Acts on one event from the worker. The caller has already dropped those about earlier turns. */
  heard(event: EarsEvent): void {
    switch (event.event) {
      case "speech":
        this.paused = false;
        return this.onset(event);
      case "resume":
        return this.onset(event);
      case "voice":
        return this.verdict(event);
      case "partner":
        if (!event.known) this.release();
        return;
      case "pause":
        if (this.held) {
          this.held.ended ??= event.at ?? this.samples / RATE;
          return;
        }
        // Something else stopping, with the caller already quiet, changes nothing.
        if (event.voice === "other" && this.paused) return;
        this.others.callerStopped(event.at ?? this.samples / RATE);
        this.paused = true;
        if (!this.asideOnly) this.on.pause();
        return;
      case "turn": {
        const over = (event.p ?? 0) >= this.options.threshold || (event.silence_ms ?? 0) >= this.options.maxSilenceMs;
        if (!over) return;
        // Speech still without a verdict counts as the caller's: losing their words is worse than answering an echo.
        this.release();
        if (this.asideOnly) this.on.aside();
        else this.on.over();
      }
    }
  }

  /** The turn's [audio], starting at mic sample [from], with speech that isn't the caller's silenced where that's safe. */
  clean(audio: Buffer, from: number): CleanAudio {
    return this.others.clean(audio, from, this.samples);
  }

  /** The host took the turn or dropped it: what's heard next starts a new one. */
  endTurn(): void {
    clearTimeout(this.held?.timer);
    this.held = undefined;
    this.asideOnly = false;
    this.paused = false;
    this.others.endTurn();
  }

  /** Speech began: the caller's, unless the worker is still judging it. */
  private onset(event: EarsEvent): void {
    const at = event.at ?? this.samples / RATE;
    const since = event.afterMask ? Date.now() - Math.min(1000, Math.max(0, (this.samples / RATE - at) * 1000)) : Date.now();
    if (event.voice === null) this.held ??= { at, since, timer: setTimeout(() => this.release(), this.options.waitMs) };
    else this.caller(at, since);
  }

  private verdict(event: EarsEvent): void {
    // With a voice too, the caller took over from it without a pause.
    if (event.until !== undefined) this.others.until(event.until, !!event.voice);
    if (event.voice !== "other") {
      // Too short to judge by voice isn't a verdict: it stays held for a real one.
      const tooShort = event.voice === "unsure" && event.sim === null && event.echo === undefined;
      if (event.voice && !tooShort) this.release();
      return;
    }
    this.others.other(event.from ?? event.at ?? this.samples / RATE);
    if (!this.held) return;
    clearTimeout(this.held.timer);
    this.held = undefined;
    if (!this.others.heardCaller()) this.asideOnly = true;
  }

  /** Held speech is the caller's: act on it as if it had been known from the start. */
  private release(): void {
    const held = this.held;
    if (!held) return;
    clearTimeout(held.timer);
    this.held = undefined;
    this.caller(held.at, held.since);
    if (held.ended === undefined) return;
    this.others.callerStopped(held.ended);
    this.paused = true;
    this.on.pause();
  }

  private caller(at: number, since: number): void {
    this.asideOnly = false;
    this.paused = false;
    this.others.callerStarted(at);
    this.on.speech(at, since);
  }
}
