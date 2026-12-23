/** What counts as the caller speaking, and what's only the reply coming back through the mic. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { SpeechGate, type EarsEvent, type GateOptions } from "../src/gate.ts";

/** A gate that writes down what it reports, fed [seconds] of audio. */
function setup(options: GateOptions = {}, seconds = 10) {
  const said: string[] = [];
  const gate: SpeechGate = new SpeechGate({
    speech: (at) => said.push(`speech ${at}`),
    pause: () => said.push("pause"),
    over: () => said.push("over"),
    aside: () => said.push("aside"),
  }, options);
  gate.audio(seconds * 32_000);
  return { said, gate, hear: (...events: EarsEvent[]) => events.forEach((event) => gate.heard(event)) };
}

test("with no reply about, speech, its pause and its end pass straight through", () => {
  const { said, hear } = setup();
  hear({ event: "speech", at: 1 }, { event: "pause", at: 2, silence_ms: 0 }, { event: "turn", p: 0.2, silence_ms: 200 },
    { event: "resume", at: 2.5 }, { event: "pause", at: 3 }, { event: "turn", p: 0.9, silence_ms: 200 });
  assert.deepEqual(said, ["speech 1", "pause", "speech 2.5", "pause", "over"]);
});

test("a long silence ends a turn whatever Smart Turn thinks", () => {
  const { said, hear } = setup();
  hear({ event: "speech", at: 1 }, { event: "pause", at: 2 }, { event: "turn", p: 0.1, silence_ms: 1000 }, { event: "turn", p: 0.1, silence_ms: 1400 });
  assert.deepEqual(said, ["speech 1", "pause", "over"]);
});

test("the reply's own echo is never speech, a pause or a turn", () => {
  const { said, hear } = setup();
  hear({ event: "speech", at: 1, voice: null }, { event: "voice", voice: "other", from: 1, at: 1.5, echo: 0.8 },
    { event: "pause", at: 1.5, voice: "other" }, { event: "turn", p: 0.9, silence_ms: 200 });
  assert.deepEqual(said, ["aside"]);
});

test("talking over the reply counts from when it started, once it's known not to be echo", () => {
  const { said, hear } = setup();
  hear({ event: "speech", at: 1, voice: null });
  assert.deepEqual(said, []);
  hear({ event: "voice", voice: "unsure", at: 1.3, sim: null, echo: 0.2 });
  assert.deepEqual(said, ["speech 1"]);
});

test("a short word that paused before its verdict still gets its pause", () => {
  const { said, hear } = setup();
  hear({ event: "speech", at: 1, voice: null }, { event: "pause", at: 1.3 }, { event: "voice", voice: "unsure", at: 1.3, sim: null, echo: 0.1 });
  assert.deepEqual(said, ["speech 1", "pause"]);
});

test("speech with no verdict counts as the caller's after a wait, or when its turn ends", async () => {
  const slow = setup({ waitMs: 20 });
  slow.hear({ event: "speech", at: 1, voice: null });
  await wait(40);
  assert.deepEqual(slow.said, ["speech 1"]);
  const over = setup();
  over.hear({ event: "speech", at: 1, voice: null }, { event: "pause", at: 1.4 }, { event: "turn", p: 0.8, silence_ms: 200 });
  assert.deepEqual(over.said, ["speech 1", "pause", "over"]);
});

test("the caller speaking after an echo takes the turn, with the echo silenced in its audio", () => {
  const { said, gate, hear } = setup();
  hear({ event: "speech", at: 1, voice: null }, { event: "voice", voice: "other", from: 1, at: 1.4, echo: 0.8 },
    { event: "voice", voice: null, at: 2, until: 2 }, { event: "resume", at: 3, voice: null }, { event: "voice", voice: "unsure", sim: null, echo: 0.1 },
    { event: "pause", at: 4 }, { event: "turn", p: 0.9, silence_ms: 200 });
  assert.deepEqual(said, ["speech 3", "pause", "over"]);
  // Audio from 1.5 s: the echo runs to 2 s, so the first half second goes and the rest stays.
  const { audio, mixed } = gate.clean(Buffer.alloc(8.5 * 32_000, 1), 1.5 * 16_000);
  assert.equal(mixed, false);
  assert.ok(audio.subarray(0, 16_000).every((byte) => byte === 0));
  assert.ok(audio.subarray(16_000).every((byte) => byte === 1));
});

test("echo that ran into the caller's words is left in, and said to be mixed", () => {
  const { gate, hear } = setup();
  hear({ event: "speech", at: 1, voice: null }, { event: "voice", voice: "other", from: 1, at: 1.4, echo: 0.8 },
    { event: "voice", voice: "unsure", at: 2, until: 2, echo: 0.2 }, { event: "resume", at: 2.05, voice: "unsure", afterMask: true });
  const heard = Buffer.alloc(9 * 32_000, 1);
  assert.deepEqual(gate.clean(heard, 16_000), { audio: heard, mixed: true });
});

test("ending a turn forgets speech still waiting for its verdict", async () => {
  const { said, gate, hear } = setup({ waitMs: 20 });
  hear({ event: "speech", at: 1, voice: null });
  gate.endTurn();
  await wait(40);
  assert.deepEqual(said, []);
});
