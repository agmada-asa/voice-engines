/**
 * Speech to text: writes down an audio file, with the time each sentence starts. Needs an Apple silicon Mac.
 *
 *   node --import tsx examples/transcribe.ts recording.m4a
 *
 * VOICE_ENGINES_PYTHON is the Python with requirements.txt installed; venv/bin/python3 if it isn't set.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pcmOf, Recognizer } from "voice-engines";

const [file] = process.argv.slice(2);
if (!file) throw new Error("Which audio file?");

/** Any audio file macOS can read, as the raw 16 kHz, 16-bit mono samples the recogniser takes. */
function samplesOf(path: string): Buffer {
  const folder = mkdtempSync(join(tmpdir(), "transcribe-"));
  try {
    const wav = join(folder, "audio.wav");
    execFileSync("afconvert", ["-f", "WAVE", "-d", "LEI16@16000", "-c", "1", path, wav]);
    return pcmOf(readFileSync(wav));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

const recognizer = new Recognizer({ python: process.env.VOICE_ENGINES_PYTHON ?? "venv/bin/python3", log: console.error });
try {
  const audio = samplesOf(file);
  await recognizer.warm();
  const began = performance.now();
  const { text, segments = [] } = await recognizer.transcribe(audio, { segments: true });
  for (const segment of segments) console.log(`${segment.start.toFixed(1).padStart(6)} s  ${segment.text.trim()}`);
  if (!segments.length) console.log(text);
  console.log(`\n${(audio.length / 32_000).toFixed(1)} s of audio in ${Math.round(performance.now() - began)} ms`);
} finally {
  await recognizer.stop();
}
