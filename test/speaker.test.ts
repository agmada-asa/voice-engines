/** Speaking in turn: one piece at a time, and nothing left waiting after a stop. */
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { Kokoro } from "../src/kokoro.ts";
import { WorkerError } from "../src/line-worker.ts";

const folder = mkdtempSync(join(tmpdir(), "voice-engines-test-"));
after(() => rmSync(folder, { recursive: true, force: true }));

/**
 * Stands in for Python and the model. It notes each start and piece in "log", takes 50 ms over a piece, and says no if
 * another arrives before it's done.
 */
const python = join(folder, "python");
const logged = join(folder, "log");
writeFileSync(python, `#!${process.execPath}
const { appendFileSync } = require("node:fs");
const note = (line) => appendFileSync(${JSON.stringify(logged)}, line + "\\n");
let busy = false;
note("started");
console.log(JSON.stringify({ ready: true }));
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, text } = JSON.parse(line);
  if (busy) return console.log(JSON.stringify({ id, error: "two at once" }));
  busy = true;
  note(text);
  setTimeout(() => {
    busy = false;
    console.log(JSON.stringify({ id, ...(text === "bad" ? { error: "no good" } : {}) }));
  }, 50);
});
`);
chmodSync(python, 0o755);

/** What the stand-in has noted since it was last asked. */
function noted(): string[] {
  const lines = readFileSync(logged, "utf8").trim().split("\n");
  writeFileSync(logged, "");
  return lines;
}

test("pieces asked for together are said one at a time, and a bad one doesn't stop the rest", { skip: process.platform === "win32" }, async (t) => {
  // Each piece's deadline starts when it's sent, so one that's waiting its turn can't run out of time.
  const kokoro = new Kokoro({ python });
  t.after(() => kokoro.killNow());
  const pieces = ["one", "bad", "three"].map((text) => kokoro.speakTo("/unused", { text, voice: "af_heart" }));
  const results = await Promise.allSettled(pieces);
  assert.deepEqual(results.map(({ status }) => status), ["fulfilled", "rejected", "fulfilled"]);
  assert.match(String((results[1] as PromiseRejectedResult).reason), /no good/);
  assert.deepEqual(noted(), ["started", "one", "bad", "three"]);
});

test("when the model can't load, everything waiting hears at once, and the next request tries again", { skip: process.platform === "win32" }, async (t) => {
  const broken = join(folder, "broken");
  writeFileSync(broken, `#!${process.execPath}
require("node:fs").appendFileSync(${JSON.stringify(logged)}, "started\\n");
setTimeout(() => console.log(JSON.stringify({ ready: false, error: "no model" })), 50);
`);
  chmodSync(broken, 0o755);
  const kokoro = new Kokoro({ python: broken });
  t.after(() => kokoro.killNow());
  const ask = () => kokoro.speakTo("/unused", { text: "one", voice: "af_heart" });
  const results = await Promise.allSettled([ask(), ask(), ask()]);
  for (const result of results) assert.match(String((result as PromiseRejectedResult).reason), /no model/);
  assert.deepEqual(noted(), ["started"]);
  await assert.rejects(ask(), /no model/);
  assert.deepEqual(noted(), ["started"]);
});

test("stopping while the model loads doesn't speak, or load it again", { skip: process.platform === "win32" }, async (t) => {
  const slow = join(folder, "slow");
  writeFileSync(slow, `#!${process.execPath}
require("node:fs").appendFileSync(${JSON.stringify(logged)}, "started\\n");
setTimeout(() => {
  console.log(JSON.stringify({ ready: true }));
  process.stdin.on("end", () => process.exit()).resume();
}, 300);
`);
  chmodSync(slow, 0o755);
  const kokoro = new Kokoro({ python: slow });
  t.after(() => kokoro.killNow());
  const piece = assert.rejects(
    kokoro.speakTo("/unused", { text: "one", voice: "af_heart" }),
    (error) => error instanceof WorkerError && error.kind === "stopped",
  );
  while (!readFileSync(logged, "utf8").includes("started")) await new Promise((resolve) => setTimeout(resolve, 5));
  await kokoro.stop();
  await piece;
  assert.equal(kokoro.loaded, false);
  assert.deepEqual(noted(), ["started"]);
});

test("stopping lets the piece being said finish and rejects the ones waiting, without loading the model again", { skip: process.platform === "win32" }, async (t) => {
  const kokoro = new Kokoro({ python });
  t.after(() => kokoro.killNow());
  await kokoro.warm();
  const pieces = ["one", "two"].map((text) => kokoro.speakTo("/unused", { text, voice: "af_heart" }));
  const results = Promise.allSettled(pieces);
  while (!readFileSync(logged, "utf8").includes("one")) await new Promise((resolve) => setTimeout(resolve, 5));
  await kokoro.stop();
  const [first, second] = await results;
  assert.equal(first.status, "fulfilled");
  assert.ok(second.status === "rejected" && second.reason instanceof WorkerError && second.reason.kind === "stopped");
  assert.deepEqual(noted(), ["started", "one"]);
  await kokoro.speakTo("/unused", { text: "again", voice: "af_heart" });
  assert.deepEqual(noted(), ["started", "again"]);
});
