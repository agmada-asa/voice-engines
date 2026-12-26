/** Downloads over bad connections: what's fetched again, what's left behind, and that nothing damaged is kept. */
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { download, madeOnce, tidy, WORKERS } from "../src/files.ts";

const FILE = randomBytes(1_000_000);
const EXPECTED = { size: FILE.length, sha256: createHash("sha256").update(FILE).digest("hex") };
const QUICK = { stallMs: 300, tries: 3, waitMs: 5, enough: 50_000 };
/** A process that has exited. */
const DEAD = Number(execFileSync(process.execPath, ["-p", "process.pid"], { encoding: "utf8" }));

/** What the server does next: how much of each reply it sends before the connection drops or goes quiet. */
let plan: { send?: number; quiet?: boolean; status?: number; ranges?: boolean; page?: string; after?: number }[] = [];
/** What it answers a request for part of the file with, if not that part. */
let refusal: number | undefined;
let requests: string[] = [];
let sent = 0;
let server: Server;
let url: string;
let folder: string;
let path: string;

before(async () => {
  server = createServer(async (request, reply) => {
    const { send, quiet, status, ranges = true, page, after: delay } = plan.shift() ?? {};
    requests.push(request.headers.range ?? "whole");
    if (delay) await wait(delay);
    if (status) return void reply.writeHead(status).end();
    if (page) return void reply.writeHead(200, { "content-length": page.length }).end(page);
    if (refusal && request.headers.range) return void reply.writeHead(refusal).end();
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
  [plan, requests, sent, refusal] = [[], [], 0, undefined];
  folder = mkdtempSync(join(tmpdir(), "voice-engines-files-"));
  path = join(folder, "model.bin");
});

afterEach(() => rmSync(folder, { recursive: true, force: true }));

/** The file is whole and nothing else is there. */
function whole(...others: string[]) {
  assert.ok(readFileSync(path).equals(FILE), "the file isn't what was sent");
  assert.deepEqual(readdirSync(folder).sort(), ["model.bin", ...others]);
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

test("a server that's slow to answer is waited for", async () => {
  plan = [{ after: QUICK.stallMs * 2 }];
  await download(url, path, EXPECTED, QUICK);
  whole();
  assert.equal(requests.length, 1);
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

test("a server that won't send part of a file is asked for all of it", async () => {
  // The last is a part with nothing to say which.
  for (refusal of [403, 416, 206]) {
    [requests, sent] = [[], 0];
    writeFileSync(`${path}.${DEAD}.partial`, FILE.subarray(0, 500_000));
    await download(url, path, EXPECTED, QUICK);
    whole();
    assert.deepEqual(requests, ["bytes=500000-", "whole"], String(refusal));
    rmSync(path);
  }
});

test("a sign-in page in place of the file doesn't cost what had arrived", async () => {
  writeFileSync(`${path}.${DEAD}.partial`, FILE.subarray(0, 950_000));
  plan = [{ page: "Sign in to use Wi-Fi" }];
  await download(url, path, EXPECTED, QUICK);
  whole();
  assert.equal(sent, 50_000);
  rmSync(path);
  plan = [{ page: "Sign in to use Wi-Fi" }];
  await download(url, path, EXPECTED, QUICK);
  whole();
});

test("a download that gets nowhere is given up, and what had arrived is kept", async () => {
  plan = Array.from({ length: 50 }, (_, i) => ({ ranges: false, send: i % 2 ? 300_000 : 200_000 }));
  await assert.rejects(download(url, path, EXPECTED, QUICK));
  assert.equal(requests.length, 5);
  requests = [];
  plan = Array.from({ length: 50 }, () => ({ send: 10 }));
  await assert.rejects(download(url, path, EXPECTED, QUICK));
  assert.deepEqual(requests, ["bytes=300000-", "bytes=300010-", "bytes=300020-"]);
});

test("what can't be used or removed doesn't stop a download", { skip: process.platform === "win32" || process.getuid?.() === 0 }, async () => {
  writeFileSync(`${path}.${DEAD}.partial`, FILE.subarray(0, 700_000), { mode: 0o400 });
  await download(url, path, EXPECTED, QUICK);
  whole();
  const target = join(folder, "model");
  const stuck = `${target}.${DEAD}.partial`;
  mkdirSync(stuck);
  writeFileSync(join(stuck, "part"), "someone else's");
  chmodSync(stuck, 0o500);
  try {
    await madeOnce(target, async (partial) => writeFileSync(partial, "made"));
    assert.equal(readFileSync(target, "utf8"), "made");
  } finally {
    chmodSync(stuck, 0o700);
  }
});

test("another copy of the library in this process keeps its own", async () => {
  const theirs = `model.bin.${process.pid}-0123abcd.partial`;
  writeFileSync(join(folder, theirs), "still arriving");
  await download(url, path, EXPECTED, QUICK);
  whole(theirs);
  assert.equal(readFileSync(join(folder, theirs), "utf8"), "still arriving");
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

test("a full disk is given its space back", async () => {
  const target = join(folder, "model");
  const full = madeOnce(target, async (partial) => {
    mkdirSync(partial);
    writeFileSync(join(partial, "part"), "finished");
    throw Object.assign(new Error("no space left"), { code: "ENOSPC" });
  });
  await assert.rejects(full, /no space left/);
  assert.deepEqual(readdirSync(folder), []);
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

/** What Kokoro leaves beside its model: an empty file that processes lock. */
const LOCK = "model.bin.lock";

test("Kokoro's CPU model isn't used half downloaded, and carries on in the next process", python, async () => {
  plan = [{ send: 950_000 }];
  assert.match(await kokoro("attempt()"), /didn't download whole: 950000 of 1000000/);
  assert.equal(existsSync(path), false);
  assert.equal(await kokoro("attempt()"), "whole");
  whole(LOCK);
  assert.equal(sent, FILE.length);
});

test("Kokoro's CPU model is downloaded whatever is in the way", python, async () => {
  const partial = `${path}.download`;
  for (refusal of [403, 416, 206]) {
    writeFileSync(partial, FILE.subarray(0, 500_000));
    assert.equal(await kokoro("attempt()"), "whole", String(refusal));
    whole(LOCK);
    rmSync(path);
  }
  refusal = undefined;
  sent = 0;
  writeFileSync(partial, FILE.subarray(0, 950_000));
  plan = [{ page: "Sign in to use Wi-Fi" }];
  assert.match(await kokoro("attempt(); attempt()"), /came as 20 bytes, not 1000000\nwhole/);
  assert.equal(sent, 50_000);
  // Damaged, and longer than the file.
  for (const wrong of [Buffer.alloc(700_000), Buffer.alloc(1_100_000)]) {
    rmSync(path);
    writeFileSync(partial, wrong);
    assert.equal(await kokoro("attempt(); attempt()"), "whole\nwhole");
  }
  rmSync(path);
  writeFileSync(partial, "someone else's", { mode: 0o400 });
  if (process.platform !== "win32") assert.equal(await kokoro("attempt()"), "whole");
});

test("two processes wanting Kokoro's CPU model download it once", python, async () => {
  assert.deepEqual(await Promise.all([kokoro("attempt()"), kokoro("attempt()"), kokoro("attempt()")]), ["whole", "whole", "whole"]);
  whole(LOCK);
  assert.equal(sent, FILE.length);
});

test("Kokoro's CPU model is downloaded where files can't be locked", { skip: python.skip || process.platform === "win32" }, async () => {
  const unlockable = `
import fcntl
def flock(*_):
    raise OSError(45, "no locks here")
fcntl.flock = flock
attempt()
`;
  assert.deepEqual(await Promise.all([kokoro(unlockable), kokoro(unlockable)]), ["whole", "whole"]);
  whole(LOCK);
  rmSync(path);
  plan = [{ send: 950_000 }];
  assert.match(await kokoro(unlockable), /didn't download whole/);
  assert.deepEqual(readdirSync(folder), [LOCK]);
});

test("a Kokoro CPU model an older version cut short is finished, and someone's own is left alone", python, async () => {
  const load = `
for name in ("onnxruntime", "kokoro_onnx"):
    sys.modules[name] = types.ModuleType(name)
sys.modules["kokoro_onnx"].Kokoro = None
def open_onnx(*_):
    if len(open(${JSON.stringify(path)}, "rb").read()) < ${FILE.length}:
        raise ValueError("can't read it")
    return "speaks"
worker.load_onnx.__globals__["open_onnx"] = open_onnx
try:
    print(worker.load_onnx())
except ValueError as error:
    print(error)
`;
  writeFileSync(path, FILE.subarray(0, 900_000));
  assert.equal(await kokoro(load), "speaks");
  whole(LOCK);
  // A look at whether it's the same up to there, then the rest.
  assert.deepEqual(requests, ["bytes=895904-", "bytes=900000-"]);
  requests = [];
  const own = Buffer.alloc(800_000, 7);
  writeFileSync(path, own);
  assert.equal(await kokoro(load), "can't read it");
  assert.ok(readFileSync(path).equals(own));
  assert.equal(requests.length, 1, "the rest was fetched for a file that isn't the start of it");
  assert.deepEqual(readdirSync(folder).sort(), ["model.bin", LOCK]);
});
