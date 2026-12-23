/** A model process's life: starting once, deadlines, dying, resting and going when idle. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { Kokoro } from "../src/kokoro.ts";
import { LineWorker, WorkerError, type LineWorkerOptions } from "../src/line-worker.ts";

/**
 * A stand-in worker. It loads for argv[1] ms, then answers each request with its "say" after "after" ms, dies on
 * "die", never answers "hang", and fails on "fail".
 */
const SCRIPT = `
setTimeout(() => {
  console.log("noise on stdout");
  console.log(JSON.stringify({ ready: true }));
  require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
    const request = JSON.parse(line);
    if (request.die) { console.error("out of memory"); process.exit(3); }
    if (request.hang) return;
    setTimeout(() => console.log(JSON.stringify({ id: request.id, ...(request.fail ? { error: "no good" } : { said: request.say, pid: process.pid }) })), request.after ?? 0);
  });
}, Number(process.argv[1]));
`;

/** A LineWorker on that script, and how many processes it has started. */
function worker(options: Partial<LineWorkerOptions> = {}, loads = 0) {
  const starts = { count: 0 };
  const line = new LineWorker({
    name: "Test model", loadMs: 10_000, idleMs: 60_000, graceMs: 200,
    spawn: () => {
      starts.count++;
      return spawn(process.execPath, ["-e", SCRIPT, String(loads)]);
    },
    ...options,
  });
  return { line, starts };
}

/** Whether an error is a WorkerError of [kind]. */
const kind = (wanted: string) => (error: unknown) => error instanceof WorkerError && error.kind === wanted;

test("starts one process for everyone who asks at once, and matches replies to requests", async (t) => {
  const { line, starts } = worker();
  t.after(() => line.killNow());
  const [slow, quick] = await Promise.all([line.ask({ say: "slow", after: 60 }, 5_000), line.ask({ say: "quick" }, 5_000), line.warm()]);
  assert.deepEqual([slow.said, quick.said, starts.count], ["slow", "quick", 1]);
  assert.ok(line.loaded);
});

test("a request that fails leaves the process running", async (t) => {
  const { line, starts } = worker();
  t.after(() => line.killNow());
  await assert.rejects(line.ask({ fail: true }, 5_000), kind("failed"));
  assert.equal((await line.ask({ say: "fine" }, 5_000)).said, "fine");
  assert.equal(starts.count, 1);
});

test("a request with no answer in time restarts the process, and fails what else was waiting", async (t) => {
  const { line, starts } = worker();
  t.after(() => line.killNow());
  await line.warm();
  const other = assert.rejects(line.ask({ hang: true }, 5_000), kind("stopped"));
  await assert.rejects(line.ask({ hang: true }, 50), kind("timeout"));
  await other;
  assert.equal((await line.ask({ say: "back" }, 5_000)).said, "back");
  assert.equal(starts.count, 2);
});

test("a process that dies says why, and is left alone for its rest", async (t) => {
  const { line, starts } = worker({ restMs: 300 });
  t.after(() => line.killNow());
  await assert.rejects(line.ask({ die: true }, 5_000), /out of memory/);
  await assert.rejects(line.ask({ say: "too soon" }, 5_000), kind("stopped"));
  assert.equal(starts.count, 1);
  await wait(320);
  assert.equal((await line.ask({ say: "back" }, 5_000)).said, "back");
});

test("someone in a hurry gives up on a slow load, which carries on for the next", async (t) => {
  const { line, starts } = worker({}, 400);
  t.after(() => line.killNow());
  await assert.rejects(line.ask({ say: "now" }, 5_000, 50), kind("loading"));
  assert.equal((await line.ask({ say: "later" }, 5_000)).said, "later");
  assert.equal(starts.count, 1);
});

test("a program that isn't there is missing, not broken", async () => {
  const { line } = worker({ spawn: () => spawn("/nowhere/python3") });
  await assert.rejects(line.warm(), kind("missing"));
});

test("Kokoro without its Python fails the request, not the app, when it was given no log", async () => {
  // A throw while handling the failed start would be uncaught, and end this process.
  const kokoro = new Kokoro({ python: "/nowhere/python3" });
  await assert.rejects(kokoro.warm(), kind("missing"));
});

test("closes when idle, but never under a request", async (t) => {
  const { line, starts } = worker({ idleMs: 100 });
  t.after(() => line.killNow());
  assert.equal((await line.ask({ say: "long", after: 300 }, 5_000)).said, "long");
  await wait(400);
  assert.equal(line.loaded, false);
  assert.equal((await line.ask({ say: "again" }, 5_000)).said, "again");
  assert.equal(starts.count, 2);
});

test("asked again while it's closing, it starts afresh once the old one has gone", async (t) => {
  const { line } = worker();
  t.after(() => line.killNow());
  const first = (await line.ask({}, 5_000)).pid;
  const stopping = line.stop();
  const second = (await line.ask({}, 5_000)).pid;
  await stopping;
  assert.notEqual(first, second);
});
