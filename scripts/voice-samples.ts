/**
 * Makes the voice samples on the docs home page: docs/public/voices/*.m4a, and what the page shows beside each one in
 * docs/.vitepress/theme/voices.json. Run it again after changing a line below or how an engine sounds.
 *
 *   VOICE_ENGINES_PYTHON=venv/bin/python3 node --import tsx scripts/voice-samples.ts
 *
 * Needs an Apple silicon Mac, for Chatterbox and afconvert.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Chatterbox, CHATTERBOX_VOICES, Kokoro, pcmOf, pronounce, spokenProse } from "../src/index.ts";

/** Each voice and what it says. The text goes through `spokenProse`, as a host's would. */
const SAMPLES = [
  { voice: "af_heart", name: "Heart", accent: "American", text: "Hi. I'm running on your own machine, so nothing you say to me leaves it." },
  { voice: "bf_emma", name: "Emma", accent: "British", text: "That's £2.50 a kilo, which is about 40% less than last week." },
  { voice: "am_michael", name: "Michael", accent: "American", text: "Take your time. I'll wait until you've finished, even if you stop for breath." },
  { voice: "bm_george", name: "George", accent: "British", text: "If you cut in while I'm talking, I'll stop. My own echo won't put me off." },
  { voice: "young", name: "Young", accent: "English", text: "Right, so I take a bit longer to get going, but I sound a lot less like a computer." },
  { voice: "american", name: "American", accent: "Deep", text: "Ask me the same thing twice, and I won't say it quite the same way. People don't." },
];

/** Bars in each waveform on the page. */
const BARS = 48;

const docs = fileURLToPath(new URL("../docs", import.meta.url));
const folder = mkdtempSync(join(tmpdir(), "voice-samples-"));
const python = process.env.VOICE_ENGINES_PYTHON ?? "venv/bin/python3";
const kokoro = new Kokoro({ python });
const chatterbox = new Chatterbox({ python });

/** Says [text] on the engine that has [voice]. */
function speak(text: string, voice: string): Promise<Buffer> {
  const own = CHATTERBOX_VOICES.find((name) => name === voice);
  return own ? chatterbox.speak({ text, voice: own }) : kokoro.speak({ text: pronounce(text), voice });
}

/** How loud [pcm] is in each of BARS equal parts, from 0 to 1. */
function levels(pcm: Buffer): number[] {
  const samples = Math.floor(pcm.length / 2);
  const loud = Array.from({ length: BARS }, (_, bar) => {
    const from = Math.floor((bar * samples) / BARS);
    const to = Math.floor(((bar + 1) * samples) / BARS);
    let sum = 0;
    for (let i = from; i < to; i++) sum += pcm.readInt16LE(i * 2) ** 2;
    return Math.sqrt(sum / Math.max(1, to - from));
  });
  const most = Math.max(...loud, 1);
  return loud.map((level) => Number((level / most).toFixed(2)));
}

try {
  mkdirSync(join(docs, "public/voices"), { recursive: true });
  const shown = [];
  for (const { voice, name, accent, text } of SAMPLES) {
    const wav = await speak(spokenProse(text), voice);
    const path = join(folder, `${voice}.wav`);
    writeFileSync(path, wav);
    execFileSync("afconvert", ["-f", "m4af", "-d", "aac", "-b", "64000", path, join(docs, `public/voices/${voice}.m4a`)]);
    const pcm = pcmOf(readFileSync(path));
    shown.push({ voice, name, accent, text, seconds: Number((pcm.length / 2 / 24_000).toFixed(1)), levels: levels(pcm) });
  }
  writeFileSync(join(docs, ".vitepress/theme/voices.json"), `${JSON.stringify(shown)}\n`);
} finally {
  await Promise.all([kokoro.stop(), chatterbox.stop()]);
  rmSync(folder, { recursive: true, force: true });
}
