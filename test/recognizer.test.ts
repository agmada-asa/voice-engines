/** Which recogniser writes the words down: Parakeet Ultra when it's sure, Whisper when it isn't or can't. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { doubtful, Recognizer, type UltraLike, type WhisperLike } from "../src/recognizer.ts";

/** A second of silence: the stand-ins below decide what was said. */
const PCM = Buffer.alloc(32_000);

/** A Recognizer over stand-ins. [heard] is Ultra's answer, or an error to fail with. */
function setup(heard: { text: string; confidence: number } | Error, { loaded = true, whisper = "whisper's words" as string | Error } = {}) {
  const calls: string[] = [];
  const ultra: UltraLike = {
    loaded,
    install: async () => (calls.push("install"), false),
    warm: async () => (calls.push("warm ultra"), loaded),
    hear: async () => {
      calls.push("ultra");
      if (heard instanceof Error) throw heard;
      return heard;
    },
    stop: async () => {},
    killNow: () => {},
  };
  const backup: WhisperLike = {
    warm: async () => {
      calls.push("warm whisper");
      if (whisper instanceof Error) throw whisper;
    },
    hear: async () => {
      calls.push("whisper");
      if (whisper instanceof Error) throw whisper;
      return { text: whisper };
    },
    stop: async () => {},
    killNow: () => {},
  };
  return { recognizer: new Recognizer({ python: "python3", ultra, whisper: backup }), calls };
}

test("words it's sure of come from Ultra alone", async () => {
  const { recognizer, calls } = setup({ text: "Open the notes", confidence: 0.96 });
  assert.equal((await recognizer.transcribe(PCM)).text, "Open the notes");
  assert.deepEqual(calls, ["ultra"]);
});

test("Whisper writes what Ultra doubts, didn't hear, or failed on", async () => {
  for (const heard of [{ text: "Digstra's algorithm", confidence: 0.7 }, { text: "", confidence: 0 }, new Error("it broke")]) {
    const { recognizer, calls } = setup(heard);
    assert.equal((await recognizer.transcribe(PCM)).text, "whisper's words");
    assert.deepEqual(calls, ["ultra", "whisper"]);
  }
});

test("a language Ultra doesn't know goes straight to Whisper", async () => {
  const { recognizer, calls } = setup({ text: "x", confidence: 1 });
  await recognizer.transcribe(PCM, { language: "ja" });
  assert.deepEqual(calls, ["whisper"]);
});

test("a lone word is taken only if it's an everyday one", () => {
  assert.equal(doubtful({ text: "Stop.", confidence: 0.65 }), false);
  assert.equal(doubtful({ text: "Nie.", confidence: 0.95 }), true);
  assert.equal(doubtful({ text: "Nie.", confidence: 0.95 }, "pl"), false);
});

test("captions come from Ultra or not at all", async () => {
  const quick = setup({ text: "so the", confidence: 0.7 });
  assert.equal(await quick.recognizer.caption(PCM), "so the");
  assert.equal(await setup({ text: "mm hm", confidence: 0.3 }).recognizer.caption(PCM), "");
  const cold = setup({ text: "so the", confidence: 0.9 }, { loaded: false });
  assert.equal(await cold.recognizer.caption(PCM), undefined);
  assert.deepEqual([quick.calls, cold.calls], [["ultra"], []]);
});

test("a call loads both; without Ultra, Whisper is what being ready waits for", async () => {
  const call = setup({ text: "", confidence: 0 });
  await call.recognizer.warm(true);
  assert.deepEqual(call.calls, ["warm ultra", "warm whisper"]);
  const dictation = setup({ text: "", confidence: 0 });
  await dictation.recognizer.warm();
  assert.deepEqual(dictation.calls, ["warm ultra"]);
  // Whisper failing is fine beside a working Ultra, and fatal without one.
  await setup({ text: "", confidence: 0 }, { whisper: new Error("no MLX") }).recognizer.warm(true);
  const neither = setup({ text: "", confidence: 0 }, { loaded: false, whisper: new Error("no MLX") });
  await assert.rejects(neither.recognizer.warm(), /no MLX/);
  assert.ok(neither.calls.includes("install"));
});
