/**
 * Which parts of a conversation's audio aren't the caller's: the reply heard back through the mic, or someone else.
 *
 * The listening worker judges speech; this keeps what it judged, so the words written down for a turn can leave the
 * rest out without changing what the caller said. Spans are in samples of the mic's audio, the clock the worker's `at`
 * times use.
 *
 * Other speech is silenced only when a pause separates it from the caller's, before their first words or after their
 * last. Speech between two of their runs, or running straight into theirs, may hold their own words misjudged, and
 * cutting it could turn what's left into something else. Such a turn is `mixed`, and its audio is kept whole.
 */
import { RATE } from "./recognizer.ts";

/** Less of a gap than this between other speech and the caller's means they ran together. A breath is longer; a word boundary isn't. */
const ADJACENT = Math.round(0.25 * RATE);

/** A stretch of audio in samples; `to` is unset while it's still going on. `joined`: it ran into or out of the caller's speech. */
interface Span {
  from: number;
  to?: number;
  joined?: boolean;
}

/** A turn's audio, ready to be written down. */
export interface CleanAudio {
  audio: Buffer;
  /** Other speech ran into the caller's words, so it's still in there, and the words may not all be theirs. */
  mixed: boolean;
}

export class OtherVoices {
  /** Speech that isn't the caller's, oldest first; the last may still be open. */
  private others: Span[] = [];
  /** The caller's speech in this turn; the last may still be open. */
  private caller: Span[] = [];

  /** Speech from [from] seconds isn't the caller's, and is still going on. */
  other(from: number): void {
    const last = this.others.at(-1);
    if (last && last.to === undefined) return;
    const start = Math.max(0, Math.round(from * RATE));
    const mine = this.caller.at(-1);
    // The caller was still talking, or had only just stopped: the two ran together.
    const joined = !!mine && (mine.to === undefined || start - mine.to < ADJACENT);
    this.others.push({ from: start, joined });
    this.callerStopped(from);
  }

  /** Other speech, if still open, ended at [to] seconds. [intoCaller]: the caller took over from it without a pause. */
  until(to: number, intoCaller = false): void {
    const last = this.others.at(-1);
    if (!last || last.to !== undefined) return;
    last.to = Math.max(last.from, Math.round(to * RATE));
    if (intoCaller) last.joined = true;
  }

  /** The caller started speaking at [at] seconds. */
  callerStarted(at: number): void {
    const last = this.caller.at(-1);
    if (last && last.to === undefined) return;
    const start = Math.max(0, Math.round(at * RATE));
    const other = this.others.at(-1);
    if (other && (other.to === undefined || start - other.to < ADJACENT)) other.joined = true;
    this.caller.push({ from: start });
  }

  /** The caller, if speaking, stopped at [at] seconds. */
  callerStopped(at: number): void {
    const last = this.caller.at(-1);
    if (last && last.to === undefined) last.to = Math.max(last.from, Math.round(at * RATE));
  }

  /** Whether any of the caller's speech has been heard in this turn. */
  heardCaller(): boolean {
    return this.caller.some((span) => (span.to ?? Infinity) > span.from);
  }

  /** The turn's [audio], which starts at sample [from] and runs up to sample [now], with separate other speech silenced. */
  clean(audio: Buffer, from: number, now: number): CleanAudio {
    const own = this.caller.map((span) => ({ from: span.from, to: span.to ?? now })).filter((span) => span.to > span.from);
    // With none of the caller's speech known, whose turn it is has already been decided: nothing is removed.
    if (!own.length) return { audio, mixed: false };
    const first = Math.min(...own.map((span) => span.from));
    const last = Math.max(...own.map((span) => span.to));
    let mixed = false;
    let out = audio;
    for (const span of this.others) {
      const to = span.to ?? now;
      if (to <= span.from || to <= from) continue;
      if (span.joined || (span.from < last && to > first)) {
        mixed = true;
        continue;
      }
      const start = Math.max(0, span.from - from) * 2;
      const end = Math.min(out.length, (to - from) * 2);
      if (end <= start) continue;
      if (out === audio) out = Buffer.from(audio);
      out.fill(0, start, end);
    }
    return { audio: out, mixed };
  }

  /** The turn was taken or dropped: the caller's spans go, and so does other speech that has ended. */
  endTurn(): void {
    this.caller = [];
    this.others = this.others.filter((span) => span.to === undefined);
  }
}
