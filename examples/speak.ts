/**
 * Text to speech: says a sentence into a WAV file.
 *
 *   node --import tsx examples/speak.ts "It costs £2.50." speech.wav bf_emma
 *
 * VOICE_ENGINES_PYTHON is the Python with requirements.txt installed; venv/bin/python3 if it isn't set.
 */
import { resolve } from "node:path";
import { Kokoro, pronounce, spokenProse } from "voice-engines";

const [text = "Hello. This was made on your own machine.", file = "speech.wav", voice = "af_heart"] = process.argv.slice(2);
const kokoro = new Kokoro({ python: process.env.VOICE_ENGINES_PYTHON ?? "venv/bin/python3", voice });

try {
  // The first run downloads the model.
  await kokoro.warm();
  const path = resolve(file);
  const began = performance.now();
  await kokoro.speakTo(path, { text: pronounce(spokenProse(text)), voice });
  console.log(`${path}, made in ${Math.round(performance.now() - began)} ms`);
} finally {
  await kokoro.stop();
}
