/** Where the workers' sources and the models live, and fetching what isn't there yet. */
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { constants, createReadStream, createWriteStream, existsSync } from "node:fs";
import { access, mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream } from "node:stream/web";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";

/** The workers folder shipped beside `src` and `dist`. */
export const WORKERS = join(dirname(fileURLToPath(import.meta.url)), "..", "workers");

/**
 * Where models and built workers are kept: one folder for every app that uses this library, so they download a model
 * once between them. VOICE_ENGINES_DIR overrides it.
 */
export function dataDir(): string {
  if (process.env.VOICE_ENGINES_DIR) return process.env.VOICE_ENGINES_DIR;
  return join(appData(), "voice-engines");
}

/** Where this platform keeps apps' data for the current user. */
function appData(): string {
  if (process.platform === "darwin") return join(homedir(), "Library", "Application Support");
  if (process.platform === "win32") return process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local");
  return process.env.XDG_DATA_HOME || join(homedir(), ".local", "share");
}

/** The SHA-256 of a file, as hex. */
export async function digest(path: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(path), hash);
  return hash.digest("hex");
}

/** What's being made in this process, by path, so two callers wanting the same thing share one attempt. */
const making = new Map<string, Promise<void>>();

function shared(path: string, make: () => Promise<void>): Promise<void> {
  const already = making.get(path);
  if (already) return already;
  const made = make().finally(() => making.delete(path));
  making.set(path, made);
  return made;
}

/** Whether the process [pid] is running. */
function running(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch (error) {
    // Someone else's.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Tells this copy of the library from another in the same process, which would have the same pid. */
const COPY = randomBytes(4).toString("hex");

/** Where this copy of the library makes [target] before it's whole. */
function partialOf(target: string): string {
  return `${target}.${process.pid}-${COPY}.partial`;
}

/** What processes that quit partway left of [target]. */
async function abandoned(target: string): Promise<string[]> {
  const start = `${basename(target)}.`;
  const names = await readdir(dirname(target)).catch(() => []);
  return names
    .filter((name) => {
      const pid = name.startsWith(start) ? /^(\d+)(?:-[0-9a-f]+)?\.partial$/.exec(name.slice(start.length))?.[1] : undefined;
      return pid !== undefined && !running(Number(pid));
    })
    .map((name) => join(dirname(target), name));
}

/** Removes what processes that quit partway left of [target], where it can. */
export async function tidy(target: string): Promise<void> {
  for (const left of await abandoned(target)) await rm(left, { recursive: true, force: true }).catch(() => {});
}

/** This copy's partial of [target], carrying on from one that was abandoned if it has none of its own. */
async function claim(target: string): Promise<string> {
  await mkdir(dirname(target), { recursive: true });
  const mine = partialOf(target);
  for (const left of await abandoned(target)) {
    if (existsSync(mine)) break;
    // A rename, so only one process gets it. One that can't be added to, such as after a run with sudo, is no use.
    await access(left, constants.W_OK).then(() => rename(left, mine)).catch(() => {});
  }
  await tidy(target);
  return mine;
}

/**
 * How long a download may stop for once it has started, how many tries in a row may get nowhere, the wait after the
 * first, and how many bytes count as getting somewhere.
 */
const PATIENCE = { stallMs: 30_000, tries: 3, waitMs: 1_000, enough: 1_000_000 };

/** A failure that trying again won't fix. */
class Final extends Error {}

/**
 * Downloads [url] to [path], checking its [size] and [sha256] when they're known. It tries again after a dropped or
 * stalled connection. With both known, what has arrived is kept and added to, even after a failure or a restart of
 * the app, unless the disk is full: the hash is of the whole file, so a bad start is still caught. Otherwise a failure
 * leaves nothing behind.
 */
export function download(url: string, path: string, expected: { size?: number; sha256?: string } = {}, patience = PATIENCE): Promise<void> {
  return shared(path, async () => {
    const { size, sha256 } = expected;
    const resumable = size !== undefined && sha256 !== undefined;
    await mkdir(dirname(path), { recursive: true });
    const partial = resumable ? await claim(path) : partialOf(path);
    const arrived = () => stat(partial).then((file) => file.size, () => 0);
    if (!resumable || (await arrived()) > size) await rm(partial, { force: true });
    // How many replies the partial is made from. If it's several and the hash is wrong, one of them may be to blame.
    let replies = (await arrived()) > 0 ? 1 : 0;
    let afresh = false;
    for (let failures = 0; ; ) {
      const had = await arrived();
      try {
        if (!resumable || had < size) {
          replies++;
          await receive(url, partial, had, size, patience.stallMs);
        }
        if (size !== undefined && (await arrived()) !== size) throw new Error(`${url} didn't download whole`);
        if (sha256 && (await digest(partial)) !== sha256) {
          await rm(partial, { force: true });
          const wrong = `${url} isn't the file expected`;
          if (afresh || replies < 2) throw new Final(wrong);
          [afresh, replies] = [true, 0];
          throw new Error(wrong);
        }
        return await rename(partial, path);
      } catch (error) {
        const full = (error as NodeJS.ErrnoException).code === "ENOSPC";
        if (!resumable || full) await rm(partial, { force: true });
        failures = (await arrived()) - had >= patience.enough ? 0 : failures + 1;
        if (full || error instanceof Final || failures >= patience.tries) throw error;
        await wait(patience.waitMs * Math.max(1, failures));
      }
    }
  });
}

/**
 * Adds the rest of [url], which is [size] bytes if that's known, to [partial], which has the first [had]. Rejects if
 * it stops for [stallMs] partway.
 */
async function receive(url: string, partial: string, had: number, size: number | undefined, stallMs: number): Promise<void> {
  const stalled = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  // Not compressed, or the range would be of the compressed file.
  const ask = (from: number) => fetch(url, { signal: stalled.signal, headers: from ? { range: `bytes=${from}-`, "accept-encoding": "identity" } : {} });
  // Worth another try: it's busy or broken, or wants us to slow down. Anything else it would only say again.
  const busy = (status: number) => status >= 500 || status === 429 || status === 408;
  try {
    let from = had;
    let reply = await ask(from);
    const rest = reply.status === 206 && reply.headers.get("content-range")?.startsWith(`bytes ${from}-`);
    if (from && !rest && !busy(reply.status)) {
      from = 0;
      // Some servers, and proxies on the way to them, refuse to send part of a file but will send it whole.
      if (reply.status !== 200) {
        await reply.body?.cancel();
        reply = await ask(from);
      }
    }
    const failed = `Couldn't download ${url}: HTTP ${reply.status}`;
    if (busy(reply.status)) throw new Error(failed);
    if (!reply.ok || !reply.body) throw new Final(failed);
    // A sign-in page, say. (The length is of what's sent, so says nothing about a compressed file.)
    const length = reply.headers.get("content-length");
    if (size !== undefined && length && !reply.headers.has("content-encoding") && from + Number(length) !== size) {
      await reply.body.cancel();
      throw new Error(`${url} sent ${length} bytes, not ${size - from}`);
    }
    // Only from here: a proxy that checks the whole file first can take minutes to answer, and fetch has its own limit.
    timer = setTimeout(() => stalled.abort(new Error(`${url} stopped sending`)), stallMs);
    // What's here already is passed over if it's sent again, so what has arrived never gets smaller.
    let skip = had - from;
    const file = createWriteStream(partial, { flags: "a" });
    try {
      await pipeline(
        Readable.fromWeb(reply.body as ReadableStream),
        async function* (chunks: AsyncIterable<Uint8Array>) {
          for await (const chunk of chunks) {
            timer?.refresh();
            if (chunk.length > skip) yield chunk.subarray(skip);
            skip = Math.max(0, skip - chunk.length);
          }
        },
        file,
      );
    } finally {
      // A write still on its way would land in the middle of the next try's.
      if (!file.closed) await once(file, "close");
    }
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Makes [target], a file or folder, with [make], which gets a private path to make it at. Renamed into place, so
 * nobody sees half of it, and another process that got there first is left to win. If it fails or the app quits, what
 * was made is there for the next [make] to carry on from, unless the disk is full.
 */
export function madeOnce(target: string, make: (partial: string) => Promise<void>): Promise<void> {
  return shared(target, async () => {
    if (existsSync(target)) return;
    const partial = await claim(target);
    await make(partial).catch(async (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOSPC") await rm(partial, { recursive: true, force: true });
      throw error;
    });
    await rename(partial, target).catch(async (error) => {
      if (!existsSync(target)) throw error;
      await rm(partial, { recursive: true, force: true });
    });
  });
}
