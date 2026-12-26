/**
 * The real models, on speech made here with macOS's `say`. Needs an Apple silicon Mac and VOICE_ENGINES_PYTHON, an
 * interpreter with requirements.txt installed; downloads whatever models aren't there yet. Run with `npm run test:live`.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { Chatterbox, CHATTERBOX_VOICES, installListener, Kokoro, Listener, pcmOf, Recognizer, Ultra, Whisper, type HearOptions } from "../../src/index.ts";

const python = process.env.VOICE_ENGINES_PYTHON ?? "python3";
const folder = mkdtempSync(join(tmpdir(), "voice-engines-live-"));
const log = (message: string) => console.log(`  ${message}`);
const kokoro = new Kokoro({ python, log });
const recognizer = new Recognizer({ python, log });
const REPLY = "A transport layer moves data between processes, while a network layer moves packets between hosts across networks.";
let reply: Buffer;

before(async () => {
  assert.ok(await new Ultra({ log }).install(), "Parakeet Ultra isn't installed");
  await Promise.all([recognizer.warm(true), installListener(), kokoro.speak({ text: REPLY, voice: "af_heart" }).then((wav) => (reply = pcmOf(wav)))]);
});

after(async () => {
  await Promise.all([kokoro.stop(), recognizer.stop()]);
  rmSync(folder, { recursive: true, force: true });
});

/** [text] spoken by the macOS [voice], as raw 16 kHz samples. */
function say(text: string, voice = "Daniel"): Buffer {
  const path = join(folder, `${Math.random()}.wav`);
  execFileSync("say", ["-v", voice, "--file-format=WAVE", "--data-format=LEI16@16000", "-o", path, text]);
  return pcmOf(readFileSync(path));
}

/** The reply as a mic near the speaker would hear it: resampled to 16 kHz, duller, quieter and [delayMs] late. */
function echoOf(pcm24: Buffer, gain: number, delayMs: number): Float32Array {
  const samples = Math.floor((pcm24.length / 2) * (2 / 3));
  const delay = Math.round(delayMs * 16);
  const out = new Float32Array(samples + delay);
  let smooth = 0;
  for (let i = 0; i < samples; i++) {
    const at = i * 1.5;
    const low = pcm24.readInt16LE(Math.floor(at) * 2);
    const high = pcm24.readInt16LE(Math.min(pcm24.length / 2 - 1, Math.ceil(at)) * 2);
    smooth += 0.6 * (low + (high - low) * (at % 1) - smooth);
    out[i + delay] = smooth * gain;
  }
  // A little of a room.
  for (let i = 900; i < out.length; i++) out[i] += 0.25 * out[i - 900];
  return out;
}

/** How loud 24 kHz [pcm] is from 0 to 1, counting only the 20 ms stretches where something is said. */
function level(pcm: Buffer): number {
  const powers: number[] = [];
  for (let at = 0; at + 960 <= pcm.length; at += 960) {
    let sum = 0;
    for (let i = at; i < at + 960; i += 2) sum += (pcm.readInt16LE(i) / 32_768) ** 2;
    powers.push(sum / 480);
  }
  const spoken = powers.filter((power) => power > Math.max(...powers) / 100);
  return Number(Math.sqrt(spoken.reduce((sum, power) => sum + power, 0) / spoken.length).toFixed(3));
}

/** [layers] of sound mixed at their start times (in seconds) over faint noise, [seconds] long. */
function mix(seconds: number, layers: [number, Float32Array | Buffer][]): Buffer {
  const mixed = new Float32Array(seconds * 16_000).map(() => (Math.random() - 0.5) * 30);
  for (const [start, sound] of layers) {
    const samples = sound instanceof Float32Array ? sound : new Int16Array(sound.buffer.slice(sound.byteOffset, sound.byteOffset + sound.length));
    samples.forEach((sample, i) => {
      const at = Math.round(start * 16_000) + i;
      if (at < mixed.length) mixed[at] += sample;
    });
  }
  const out = Buffer.alloc(mixed.length * 2);
  mixed.forEach((sample, i) => out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(sample))), i * 2));
  return out;
}

/**
 * Hears [mic] in real time while the reply plays from 0.5 s, and returns what happened and when, in seconds.
 * With [late], the reply's audio reaches the listener that many seconds after it started playing.
 */
async function listen(mic: Buffer, late?: number): Promise<{ what: string; at: number }[]> {
  const events: { what: string; at: number }[] = [];
  let sent = 0;
  const heard = (what: string) => events.push({ what, at: sent / 32_000 });
  await new Promise<void>((resolve, reject) => {
    const listener: Listener = new Listener({
      python, log,
      on: {
        ready: () => void (async () => {
          const starts = 16_000 - (16_000 % 1280);
          const arrives = late === undefined ? undefined : starts + Math.round(late * 25) * 1280;
          if (arrives === undefined) listener.reply(1, reply);
          const began = Date.now();
          for (; sent < mic.length; sent += 1280) {
            if (sent === starts) listener.playing(1);
            if (sent === arrives) listener.reply(1, reply);
            listener.audio(mic.subarray(sent, sent + 1280));
            await wait(Math.max(0, began + sent / 32 - Date.now()));
          }
          await wait(200);
          listener.close();
          resolve();
        })(),
        failed: reject,
        speech: () => heard("speech"),
        pause: () => heard("pause"),
        over: () => (heard("over"), listener.endTurn()),
        aside: () => (heard("aside"), listener.endTurn()),
      },
    });
  });
  return events;
}

test("Kokoro speaks a sentence that the recogniser reads back", async () => {
  // At 24 kHz it's read as 16 kHz, so take it through the same path as the echo, at full level and without the delay.
  const mic = mix(9, [[0.2, echoOf(reply, 1, 0)]]);
  const began = Date.now();
  const { text } = await recognizer.transcribe(mic, { language: "en" });
  log(`${Date.now() - began} ms: ${text}`);
  assert.match(text, /transport layer moves data between processes.*across networks/i);
});

test("Chatterbox speaks what it's given in each voice, at one level and with the silence cut", async () => {
  const chatterbox = new Chatterbox({ python, log });
  try {
    for (const voice of CHATTERBOX_VOICES) {
      const short = pcmOf(await chatterbox.speak({ text: "Yes.", voice }));
      const long = pcmOf(await chatterbox.speak({ text: `${REPLY} ${REPLY} It ends here, after minus 3 seconds.`, voice }));
      const loudness = [short, long].map(level);
      const { text } = await recognizer.transcribe(mix(Math.ceil(long.length / 48_000) + 1, [[0.2, echoOf(long, 1, 0)]]), { language: "en" });
      log(`${voice}: ${short.length / 48_000} s and ${long.length / 48_000} s, loudness ${loudness.join(" and ")}: ${text}`);
      // Over 300 characters, so it's said in two parts.
      assert.match(text, /transport layer.*across networks.*transport layer.*across networks.*ends here.*(?:minus|-) ?(?:3|three) seconds/is);
      assert.ok(short.length / 48_000 < 1.5, "the silence around a short piece wasn't cut");
      for (const loud of loudness) assert.ok(loud > 0.055 && loud < 0.09, `loudness ${loud}`);
    }
    // Numbers take far longer to say than they look, and the model stops at 32 s whether or not it has finished.
    const readings = Array.from({ length: 24 }, (_, i) => (11 + ((i * 377) % 89) + i / 100).toFixed(2)).join(", ");
    const list = pcmOf(await chatterbox.speak({ text: `The readings were ${readings}, and the last one is the highest.`, voice: "american" }));
    const { text } = await recognizer.transcribe(mix(Math.ceil(list.length / 48_000) + 1, [[0.2, echoOf(list, 1, 0)]]), { language: "en" });
    log(`${list.length / 48_000} s of readings: ${text}`);
    assert.ok(list.length / 48_000 > 34, "the readings were cut off");
    assert.match(text, /last one is the highest/i);
    // Left to itself, the model makes up words for this.
    assert.equal(level(pcmOf(await chatterbox.speak({ text: "...", voice: "young" }))) || 0, 0);
    await assert.rejects(chatterbox.speak({ text: "Hello.", voice: "../young" as "young" }), /no Chatterbox voice/);
  } finally {
    await chatterbox.stop();
  }
});

test("sentences are written down right", async () => {
  for (const [spoken, wanted] of [
    ["What's the difference between a transport layer and a network layer?", /transport layer and a network layer/i],
    ["Wait, stop.", /wait,? stop/i],
    ["Is a semaphore the same thing as a mutex?", /semaphore the same thing as a mutex/i],
  ] as const) {
    const pcm = say(spoken);
    const began = Date.now();
    const { text } = await recognizer.transcribe(pcm, { language: "en", fast: true });
    log(`${Date.now() - began} ms: ${text}`);
    assert.match(text, wanted);
  }
});

test("Whisper finds the language itself, and times each word", async () => {
  const whisper = new Whisper({ python, log });
  const path = join(folder, "whisper.pcm");
  try {
    for (const [voice, spoken, language, wanted] of [
      ["Daniel", "What's the difference between a transport layer and a network layer?", "en", /transport layer and a network layer/i],
      ["Anna", "Kannst du mir bitte sagen, wie spät es ist?", "de", /wie spät es ist/i],
    ] as const) {
      writeFileSync(path, say(spoken, voice));
      const began = Date.now();
      const heard = await whisper.hear(path, { segments: true }, 60_000);
      log(`${Date.now() - began} ms, ${heard.language}: ${heard.text}`);
      assert.equal(heard.language, language);
      assert.match(heard.text, wanted);
      const words = heard.segments?.flatMap((segment) => segment.words ?? []) ?? [];
      assert.equal(words.map(({ text }) => text).join("").trim(), heard.text);
      words.forEach((word, i) => assert.ok(word.end >= word.start && word.start >= (words[i - 1]?.start ?? 0), "the words are out of order"));
    }
    // Encoding the audio takes most of the time, and it should be done once. When the language and the word times each
    // did it again, this took nearly three times as long as the words alone.
    writeFileSync(path, say("What's the difference between a transport layer and a network layer?"));
    const quickest = async (options: HearOptions) => {
      const times: number[] = [];
      for (let i = 0; i < 3; i++) {
        const began = performance.now();
        await whisper.hear(path, options, 60_000);
        times.push(performance.now() - began);
      }
      return Math.min(...times);
    };
    const [alone, everything] = [await quickest({ language: "en" }), await quickest({ segments: true })];
    log(`${Math.round(alone)} ms for the words, ${Math.round(everything)} ms with the language and word times`);
    assert.ok(everything < alone * 2, "the audio was encoded more than once");
    // Nothing from the last request is left in the next one's words.
    writeFileSync(path, say("Wait, stop.", "Samantha"));
    assert.match((await whisper.hear(path, { fast: true }, 60_000)).text, /^wait,? stop\W*$/i);
  } finally {
    await whisper.stop();
  }
});

// Listening runs in real time, so these go side by side.
test("listening while a reply plays", { concurrency: true }, async (t) => {
  await Promise.all([
    ...[[0.5, 60], [0.12, 180], [0.3, 400]].map(([gain, delay]) =>
      t.test(`an echo at ${gain} of the reply's level, ${delay} ms late, isn't the caller`, async () => {
        const events = await listen(mix(10, [[0.5, echoOf(reply, gain, delay)]]));
        log(`echo ${gain}/${delay}: ${JSON.stringify(events)}`);
        assert.deepEqual(events.filter(({ what }) => what === "speech" || what === "over"), []);
      })),
    t.test("an echo whose audio comes after it started playing isn't the caller", async () => {
      const events = await listen(mix(10, [[0.5, echoOf(reply, 0.5, 60)]]), 0.8);
      log(`late audio: ${JSON.stringify(events)}`);
      assert.deepEqual(events.filter(({ what }) => what === "speech" || what === "over"), []);
    }),
    t.test("the caller cutting in over the echo is heard, and takes the turn", async () => {
      const events = await listen(mix(10, [[0.5, echoOf(reply, 0.2, 120)], [3, say("Wait, stop, what does a router do?")]]));
      log(`cut in: ${JSON.stringify(events)}`);
      const speech = events.find(({ what }) => what === "speech");
      assert.ok(speech && speech.at > 3 && speech.at < 4.2, "heard within 1.2 s of starting");
      assert.ok(events.some(({ what }) => what === "over"));
    }),
    t.test("the caller cutting in with no echo at all is heard", async () => {
      const events = await listen(mix(8, [[3, say("Wait, stop, what does a router do?", "Samantha")]]));
      log(`no echo: ${JSON.stringify(events)}`);
      const speech = events.find(({ what }) => what === "speech");
      assert.ok(speech && speech.at > 3 && speech.at < 4.2);
      assert.ok(events.some(({ what }) => what === "over"));
    }),
  ]);
});
