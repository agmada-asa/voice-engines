/**
 * Telling the reply's echo by its words, for echo the listening worker can't tell by its sound.
 *
 * An echo canceller takes about a second to settle each time a reply starts. What gets past it until then is scraps of
 * the reply, too damaged to match its audio, but a recogniser still writes most of their letters: "CPIP" for "TCP/IP
 * is", "the act" for "the set". So this keeps what the reply was saying when, and compares.
 */

/** How long after a word plays the mic can still be hearing it, in seconds. */
const LATE = 1;
/** How far off the guess at which word is playing can be, in seconds. */
const SLACK = 0.4;
/** Characters Kokoro says in a second, for a piece whose audio hasn't come yet. */
const PACE = 15;
/** How long before its first word a turn's audio usually starts, in seconds. */
const LEAD = 0.3;
/** The share of the heard letters that may differ from the reply's: as playback starts, and once the canceller has settled. */
const DIFFERENT = { settling: 0.34, settled: 0.15 };
/** How long the canceller may take to settle, in seconds from when playback starts after a silence. */
const SETTLING = 2;
/** A silence between pieces shorter than this, in seconds, doesn't unsettle it. */
const GAP = 1;
/** Once it has settled, fewer letters than this must be the reply's exactly, and whole words of it: one changed letter makes "that" of "what". */
const SHORT = 6;
/** The caller's even when the reply is saying them too: missing one of these is worse than answering an echo. */
const COMMANDS = /^(?:(?:no|yes|yeah|stop|wait|pause|hold on|hang on|hey|sorry|okay|ok|what|why|how|who|when|where|go on|carry on|next|again|repeat that|say that again|hello|hi|thanks|thank you|right|sure|really|cool|true|false|skip|more|enough|quiet|louder|slower|faster|shorter|start again|help)\s*)+$/;

/** [text] as lower-case words, with anything that isn't a letter or digit between them dropped. */
function wordsOf(text: string): string[] {
  return text.toLowerCase().replace(/['’]/g, "").split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/** The fewest single-letter changes that turn [heard] into some stretch of [reply]'s letters that starts where a word does. */
function changes(heard: string, reply: string[]): number {
  const said = reply.join("");
  let row = new Array<number>(said.length + 1).fill(Infinity);
  let start = 0;
  for (const word of reply) {
    row[start] = 0;
    start += word.length;
  }
  for (let i = 1; i <= heard.length; i++) {
    const next = [i];
    for (let j = 1; j <= said.length; j++) {
      next[j] = Math.min(row[j - 1] + (heard[i - 1] === said[j - 1] ? 0 : 1), row[j] + 1, next[j - 1] + 1);
    }
    row = next;
  }
  return Math.min(...row);
}

/**
 * Whether [heard] is what's left of [said], the words the reply was saying at the time. [settling] allows for how
 * damaged the echo is just after playback starts.
 */
export function echoes(heard: string, said: string, settling = false): boolean {
  const words = wordsOf(heard);
  const reply = wordsOf(said);
  const letters = words.join("");
  if (!letters || !reply.length || COMMANDS.test(words.join(" "))) return false;
  if (reply.join("").includes(letters) && letters.length >= 4) return true;
  if (letters.length < SHORT && !settling) return ` ${reply.join(" ")} `.includes(` ${words.join(" ")} `);
  return changes(letters, reply) <= letters.length * (settling ? DIFFERENT.settling : DIFFERENT.settled);
}

/** A piece of the reply: its words, how long they take, and when it played, in seconds of mic audio. */
interface Piece {
  text: string;
  seconds: number;
  from?: number;
  to?: number;
}

export class ReplyWords {
  private readonly pieces = new Map<number, Piece>();

  /** Piece [id] says [text]. */
  says(id: number, text: string): void {
    this.pieces.set(id, { text, seconds: text.length / PACE });
    for (const old of [...this.pieces.keys()].slice(0, -16)) this.pieces.delete(old);
  }

  /** Piece [id]'s audio lasts [seconds]. */
  lasts(id: number, seconds: number): void {
    const piece = this.pieces.get(id);
    if (piece) piece.seconds = seconds;
  }

  /** Piece [id] started playing [at] seconds into the mic's audio. */
  playing(id: number, at: number): void {
    const piece = this.pieces.get(id);
    if (piece) piece.from = at;
  }

  /** Playback stopped [at] seconds into the mic's audio. */
  quiet(at: number): void {
    for (const piece of this.pieces.values()) if (piece.from !== undefined) piece.to ??= at;
  }

  /**
   * Whether the words heard from [from] to [to] are only the reply's. Never once it has finished: "a queue" right
   * after "is it a stack or a queue?" is the caller's answer.
   */
  heard(words: string, from: number, to: number): boolean {
    return this.playedDuring(from + LEAD, to) && echoes(words, this.during(from, to), this.settling(from, to));
  }

  /** Whether any of the reply was playing between [from] and [to]. */
  private playedDuring(from: number, to: number): boolean {
    for (const { from: start, to: stop, seconds } of this.pieces.values()) {
      if (start !== undefined && start < to && Math.min(start + seconds, stop ?? Infinity) > from) return true;
    }
    return false;
  }

  /** Whether speech from [at] to [end] may be the first moments of playback. */
  private settling(at: number, end: number): boolean {
    let began: number | undefined;
    let ended = -Infinity;
    for (const { from, to, seconds } of this.pieces.values()) {
      if (from === undefined || from > end) continue;
      if (from - ended > GAP) began = from;
      ended = Math.min(from + seconds, to ?? Infinity);
    }
    return began !== undefined && at - began <= SETTLING + LATE;
  }

  /** The words the mic may have been hearing from [from] to [to], in whole words. */
  during(from: number, to: number): string {
    const said: string[] = [];
    for (const { text, seconds, from: start, to: stop } of this.pieces.values()) {
      if (start === undefined || seconds <= 0) continue;
      const first = (from - LATE - SLACK - start) / seconds;
      const last = (Math.min(to, stop ?? Infinity) + SLACK - start) / seconds;
      if (first >= 1 || last <= 0) continue;
      const a = text.lastIndexOf(" ", Math.max(0, Math.floor(first * text.length))) + 1;
      const end = text.indexOf(" ", Math.max(0, Math.ceil(last * text.length)));
      said.push(text.slice(a, end < 0 || last >= 1 ? undefined : end));
    }
    return said.join(" ");
  }
}
