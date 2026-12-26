/** Downloads over bad connections: what's fetched again, what's left behind, and that nothing damaged is kept. */
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { download, madeOnce, tidy, WORKERS } from "../src/files.ts";

const FILE = randomBytes(1_000_000);
const EXPECTED = { size: FILE.length, sha256: createHash("sha256").update(FILE).digest("hex") };
const QUICK = { stallMs: 300, tries: 3, waitMs: 5 };
/** A process that has exited. */
const DEAD = Number(execFileSync(process.execPath, ["-p", "process.pid"], { encoding: "utf8" }));

/** What the server does next: how much of each reply it sends before the connection drops or goes quiet. */
let plan: { send?: number; quiet?: boolean; status?: number; ranges?: boolean }[] = [];
let requests: string[] = [];
let sent = 0;
let server: Server;
let url: string;
let folder: string;
let path: string;

before(async () => {
  server = createServer((request, reply) => {
    const { send, quiet, status, ranges = true } = plan.shift() ?? {};
    requests.push(request.headers.range ?? "whole");
    if (status) return void reply.writeHead(status).end();
    const from = ranges ? Number(/bytes=(\d+)-/.exec(request.headers.range ?? "")?.[1] ?? 0) : 0;
    const body = FILE.subarray(from, send === undefined ? undefined : from + send);
    reply.writeHead(from ? 206 : 200, {
      "content-length": FILE.length - from,
      ...(from ? { "content-range": `bytes ${from}-${FILE.length - 1}/${FILE.length}` } : {}),
    });
    sent += body.length;
    // Given a moment to arrive, as a connection that drops loses what was on its way.
    reply.write(body, () => send !== undefined && !quiet && setTimeout(() => reply.destroy(), 50));
    if (send === undefined) reply.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/model.bin`;
});

after(() => {
  server.closeAllConnections();
  server.close();
});

beforeEach(() => {
  [plan, requests, sent] = [[], [], 0];
  folder = mkdtempSync(join(tmpdir(), "voice-engines-files-"));
  path = join(folder, "model.bin");
});

afterEach(() => rmSync(folder, { recursive: true, force: true }));

/** The file is whole and nothing else is there. */
function whole() {
  assert.ok(readFileSync(path).equals(FILE), "the file isn't what was sent");
  assert.deepEqual(readdirSync(folder), ["model.bin"]);
}

test("a dropped download carries on from where it stopped", async () => {
  plan = [{ send: 600_000 }, { send: 300_000 }];
  await download(url, path, EXPECTED, QUICK);
  whole();
  assert.deepEqual(requests, ["whole", "bytes=600000-", "bytes=900000-"]);
  assert.equal(sent, FILE.length, "something was sent twice");
});

test("a download that stops sending is dropped, and carries on", async () => {
  plan = [{ send: 600_000, quiet: true }];
  await download(url, path, EXPECTED, QUICK);
  whole();
  assert.equal(sent, FILE.length);
});

test("what arrived before a failure is used the next time it's asked for", async () => {
  plan = [{ send: 950_000 }, ...Array.from({ length: 3 }, () => ({ status: 503 }))];
  await assert.rejects(download(url, path, EXPECTED, QUICK), /HTTP 503/);
  assert.equal(existsSync(path), false);
  await download(url, path, EXPECTED, QUICK);
  whole();
  assert.equal(sent, FILE.length);
});

test("what a process left when it quit is carried on from, and a running one's is left alone", async () => {
  writeFileSync(`${path}.${DEAD}.partial`, FILE.subarray(0, 700_000));
  writeFileSync(`${path}.${process.ppid}.partial`, "another app's");
  await download(url, path, EXPECTED, QUICK);
  assert.ok(readFileSync(path).equals(FILE));
  assert.equal(sent, 300_000);
  assert.deepEqual(readdirSync(folder).sort(), ["model.bin", `model.bin.${process.ppid}.partial`]);
});

test("a damaged start is caught by the hash, and the file fetched afresh", async () => {
  const damaged = Buffer.from(FILE.subarray(0, 700_000));
  damaged[350_000] ^= 1;
  writeFileSync(`${path}.${DEAD}.partial`, damaged);
  await download(url, path, EXPECTED, QUICK);
  whole();
  assert.deepEqual(requests, ["bytes=700000-", "whole"]);
});

test("a server that ignores ranges sends it all again", async () => {
  plan = [{ send: 600_000 }, { ranges: false }];
  await download(url, path, EXPECTED, QUICK);
  whole();
});

test("the wrong file is refused at once, and not kept", async () => {
  await assert.rejects(download(url, path, { size: FILE.length, sha256: "0".repeat(64) }, QUICK), /isn't the file expected/);
  assert.deepEqual(readdirSync(folder), []);
  assert.equal(requests.length, 1);
});

test("a file that isn't there isn't asked for again", async () => {
  plan = [{ status: 404 }];
  await assert.rejects(download(url, path, EXPECTED, QUICK), /HTTP 404/);
  assert.equal(requests.length, 1);
});

test("without a hash to check, nothing is carried on from or left behind", async () => {
  plan = Array.from({ length: 3 }, () => ({ send: 600_000 }));
  await assert.rejects(download(url, path, {}, QUICK));
  assert.deepEqual(requests, ["whole", "whole", "whole"]);
  assert.deepEqual(readdirSync(folder), []);
  await download(url, path, {}, QUICK);
  whole();
});

test("two callers share one download", async () => {
  await Promise.all([download(url, path, EXPECTED, QUICK), download(url, path, EXPECTED, QUICK)]);
  whole();
  assert.equal(sent, FILE.length);
});

test("a folder that couldn't be finished is carried on from, in this process or the next", async () => {
  const target = join(folder, "model");
  const make = (last: () => void) => async (partial: string) => {
    mkdirSync(partial, { recursive: true });
    writeFileSync(join(partial, "part"), "kept", { flag: "a" });
    last();
  };
  mkdirSync(`${target}.${DEAD}.partial`);
  writeFileSync(join(`${target}.${DEAD}.partial`, "part"), "kept");
  const failing = make(() => {
    throw new Error("no network");
  });
  await assert.rejects(madeOnce(target, failing), /no network/);
  await Promise.all([madeOnce(target, make(() => {})), madeOnce(target, failing)]);
  assert.equal(readFileSync(join(target, "part"), "utf8"), "keptkeptkept");
  assert.deepEqual(readdirSync(folder), ["model"]);
});

test("tidying removes only what processes that have gone left", async () => {
  for (const name of [`model.${DEAD}.partial`, `model.${process.ppid}.partial`, `other.${DEAD}.partial`]) mkdirSync(join(folder, name));
  await tidy(join(folder, "model"));
  assert.deepEqual(readdirSync(folder).sort(), [`model.${process.ppid}.partial`, `other.${DEAD}.partial`]);
});

/** Runs [script] in workers/kokoro_worker.py's own namespace, without its packages, with FILE as its model. */
function kokoro(script: string): Promise<string> {
  const setup = `
import runpy, sys, types
sys.path.insert(0, ${JSON.stringify(WORKERS)})
for name in ("numpy", "speaking", "certifi"):
    sys.modules[name] = types.ModuleType(name)
sys.modules["speaking"].serve = lambda load: None
sys.modules["certifi"].where = lambda: None
sys.argv = ["kokoro_worker.py", ${JSON.stringify(folder)}, "af_heart", "1"]
worker = types.SimpleNamespace(**runpy.run_path(${JSON.stringify(join(WORKERS, "kokoro_worker.py"))}))
worker.download.__globals__.update(RELEASE=${JSON.stringify(url.replace("/model.bin", ""))}, ONNX_FILES={"model.bin": (${EXPECTED.size}, "${EXPECTED.sha256}")})
def attempt():
    try:
        worker.download("model.bin")
        print("whole")
    except Exception as error:
        print(error)
`;
  return new Promise((resolve, reject) => {
    const child = spawn("python3", ["-IB", "-c", `${setup}${script}`]);
    let printed = "";
    let failed = "";
    child.stdout.on("data", (chunk) => (printed += chunk));
    child.stderr.on("data", (chunk) => (failed += chunk));
    child.on("exit", (code) => (code === 0 ? resolve(printed.trim()) : reject(new Error(failed))));
  });
}

const python = { skip: spawnSync("python3", ["--version"]).status !== 0 };

test("Kokoro's CPU model isn't used half downloaded, and carries on in the next process", python, async () => {
  plan = [{ send: 950_000 }];
  assert.match(await kokoro("attempt()"), /didn't download whole: 950000 of 1000000/);
  assert.equal(existsSync(path), false);
  // On Windows a process can't tell whether another has gone, so it starts again.
  assert.equal(await kokoro("attempt()"), "whole");
  assert.ok(readFileSync(path).equals(FILE));
  if (process.platform === "win32") return;
  whole();
  assert.equal(sent, FILE.length);
});

test("Kokoro's CPU model is checked, and replaced if an older version kept half of it", python, async () => {
  writeFileSync(`${path}.${DEAD}.download`, Buffer.alloc(700_000));
  assert.equal(await kokoro("attempt(); attempt()"), process.platform === "win32" ? "whole\nwhole" : `model.bin isn't the file expected\nwhole`);
  writeFileSync(path, FILE.subarray(0, 900_000));
  const load = `
for name in ("onnxruntime", "kokoro_onnx"):
    sys.modules[name] = types.ModuleType(name)
sys.modules["kokoro_onnx"].Kokoro = None
def open_onnx(*_):
    if len(open(${JSON.stringify(path)}, "rb").read()) < ${FILE.length}:
        raise ValueError("damaged")
    return "speaks"
worker.load_onnx.__globals__["open_onnx"] = open_onnx
print(worker.load_onnx())
`;
  assert.equal(await kokoro(load), "speaks");
  assert.ok(readFileSync(path).equals(FILE));
});
