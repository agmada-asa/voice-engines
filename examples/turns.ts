/**
 * Turn taking: plays an audio file to the listener as if it were a microphone, and prints what it hears happen and the
 * words of each turn. Needs an Apple silicon Mac.
 *
 *   node --import tsx examples/turns.ts recording.m4a
 *
 * VOICE_ENGINES_PYTHON is the Python with requirements.txt installed; venv/bin/python3 if it isn't set.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { installListener, Listener, pcmOf, RATE, Recognizer } from "voice-engines";

const [file] = process.argv.slice(2);
if (!file) throw new Error("Which audio file?");
const python = process.env.VOICE_ENGINES_PYTHON ?? "venv/bin/python3";

/** Any audio file macOS can read, as the raw 16 kHz, 16-bit mono samples the listener takes. */
function samplesOf(path: string): Buffer {
  const folder = mkdtempSync(join(tmpdir(), "turns-"));
  try {
    const wav = join(folder, "audio.wav");
    execFileSync("afconvert", ["-f", "WAVE", "-d", "LEI16@16000", "-c", "1", path, wav]);
    return pcmOf(readFileSync(wav));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

// Two seconds of quiet at the end, so the last turn can finish.
const mic = Buffer.concat([samplesOf(file), Buffer.alloc(RATE * 2 * 2)]);
/** 80 ms of audio, which is about what a microphone gives at a time. */
const CHUNK = Math.round(RATE * 0.08) * 2;

const recognizer = new Recognizer({ python });
await Promise.all([recognizer.warm(true), installListener()]);

let sent = 0;
let turn: Buffer[] = [];
const answers: Promise<void>[] = [];
const say = (what: string) => console.log(`${(sent / 2 / RATE).toFixed(1).padStart(6)} s  ${what}`);

await new Promise<void>((done, failed) => {
  const listener = new Listener({
    python,
    on: {
      ready: () => void (async () => {
        for (const began = Date.now(); sent < mic.length; sent += CHUNK) {
          const pcm = mic.subarray(sent, sent + CHUNK);
          turn.push(pcm);
          listener.audio(pcm);
          await wait(Math.max(0, began + (sent / 2 / RATE) * 1000 - Date.now()));
        }
        listener.close();
        done();
      })(),
      speech: () => say("speaking"),
      pause: () => say("paused"),
      aside: () => {
        turn = [];
        listener.endTurn();
      },
      over: () => {
        const said = Buffer.concat(turn);
        turn = [];
        listener.endTurn();
        const at = sent;
        answers.push(recognizer.transcribe(said, { fast: true }).then(({ text }) => console.log(`${(at / 2 / RATE).toFixed(1).padStart(6)} s  finished: ${text}`)));
      },
      failed,
    },
  });
}).finally(async () => {
  await Promise.allSettled(answers);
  await recognizer.stop();
});
