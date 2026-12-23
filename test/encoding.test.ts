/** Text reaches a Python worker whole even where Python's own encoding isn't UTF-8, as on Windows. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { WORKERS } from "../src/files.ts";

/** What a worker reads when Node sends [text] and Python would otherwise read Latin-1. */
function read(text: string, prepare: string): string {
  const script = [
    "import json, sys",
    // Stands in for Windows, where this is the default.
    "sys.stdin.reconfigure(encoding='latin-1')",
    `sys.path.insert(0, ${JSON.stringify(WORKERS)})`,
    "import voice_common",
    prepare,
    "print(json.dumps(json.loads(sys.stdin.readline())['text']))",
  ].join("\n");
  const ran = spawnSync(process.env.VOICE_ENGINES_PYTHON ?? "python3", ["-IB", "-c", script], { input: `${JSON.stringify({ text })}\n`, encoding: "utf8" });
  assert.equal(ran.status, 0, ran.stderr);
  return JSON.parse(ran.stdout) as string;
}

test("a worker reads requests as UTF-8 whatever the system's encoding", () => {
  const text = "It’s £2.50 – naïve café";
  assert.notEqual(read(text, "pass"), text, "without it the text is garbled, so this test means something");
  assert.equal(read(text, "voice_common.read_utf8()"), text);
});
