/** A worker mustn't outlive its host, even one that's killed before it can clean up. */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { WORKERS } from "../src/files.ts";

/** What every worker does first, then a minute of work that never looks at its input. */
const WORKER = `
import sys, time
sys.path.insert(0, sys.argv[1])
from voice_common import leave_with_parent
leave_with_parent()
print("working", flush=True)
time.sleep(60)
`;

/** A host that starts that worker, reports its pid once it's working, and stays up. */
const HOST = `
const worker = require("node:child_process").spawn("python3", ["-IB", "-c", ${JSON.stringify(WORKER)}, process.argv[1]]);
worker.stdout.once("data", () => console.log(worker.pid));
setInterval(() => {}, 1000);
`;

/** Whether a process is running. */
function running(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

test("a busy worker goes when its host is killed", { skip: spawnSync("python3", ["--version"]).status !== 0 }, async () => {
  const host = spawn(process.execPath, ["-e", HOST, WORKERS]);
  const [line] = (await once(host.stdout, "data")) as [Buffer];
  const pid = Number(line);
  assert.ok(running(pid));
  host.kill("SIGKILL");
  for (let waited = 0; running(pid) && waited < 5_000; waited += 100) await wait(100);
  assert.equal(running(pid), false);
});
