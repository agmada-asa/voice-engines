/** Where the workers' sources and the models live, and fetching what isn't there yet. */
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { mkdir, readdir, rename, rm, stat } from "node:fs/promises";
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

/** Where this process makes [target] before it's whole. */
function partialOf(target: string): string {
  return `${target}.${process.pid}.partial`;
}

/** What processes that quit partway left of [target]. */
async function abandoned(target: string): Promise<string[]> {
  const start = `${basename(target)}.`;
  const names = await readdir(dirname(target)).catch(() => []);
  return names
    .filter((name) => {
      const pid = name.startsWith(start) ? /^(\d+)\.partial$/.exec(name.slice(start.length))?.[1] : undefined;
      return pid !== undefined && !running(Number(pid));
    })
    .map((name) => join(dirname(target), name));
}

/** Removes what processes that quit partway left of [target]. */
export async function tidy(target: string): Promise<void> {
  for (const left of await abandoned(target)) await rm(left, { recursive: true, force: true });
}

/** This process's partial of [target], carrying on from one that was abandoned if it has none of its own. */
async function claim(target: string): Promise<string> {
  await mkdir(dirname(target), { recursive: true });
  const mine = partialOf(target);
  // A rename, so only one process gets it.
  for (const left of await abandoned(target)) if (!existsSync(mine)) await rename(left, mine).catch(() => {});
  await tidy(target);
  return mine;
}

/** How long a download may go without receiving anything, how many tries in a row may get nowhere, and the wait after the first. */
const PATIENCE = { stallMs: 30_000, tries: 3, waitMs: 1_000 };

/** A failure that trying again won't fix. */
class Final extends Error {}

/**
 * Downloads [url] to [path], checking its [size] and [sha256] when they're known. It tries again after a dropped or
 * stalled connection. With both known, it carries on from what had arrived, even after a failure or a restart of the
 * app: the hash is of the whole file, so a bad start is still caught. Otherwise a failure leaves nothing behind.
 */
export function download(url: string, path: string, expected: { size?: number; sha256?: string } = {}, patience = PATIENCE): Promise<void> {
  return shared(path, async () => {
    const { size, sha256 } = expected;
    const partial = await claim(path);
    const arrived = () => stat(partial).then((file) => file.size, () => 0);
    const resumable = size !== undefined && sha256 !== undefined;
    if (!resumable || (await arrived()) > size) await rm(partial, { force: true });
    // Whether some of it came from an earlier attempt, and may be what's wrong if the hash is.
    let inherited = (await arrived()) > 0;
    for (let failures = 0; ; ) {
      const had = await arrived();
      try {
        if (!resumable || had < size) await receive(url, partial, had, patience.stallMs);
        if (size !== undefined && (await arrived()) !== size) throw new Error(`${url} didn't download whole`);
        if (sha256 && (await digest(partial)) !== sha256) {
          await rm(partial, { force: true });
          const wrong = `${url} isn't the file expected`;
          if (!inherited) throw new Final(wrong);
          inherited = false;
          throw new Error(wrong);
        }
        return await rename(partial, path);
      } catch (error) {
        const full = (error as NodeJS.ErrnoException).code === "ENOSPC";
        if (!resumable || full) await rm(partial, { force: true });
        failures = (await arrived()) > had ? 0 : failures + 1;
        if (full || error instanceof Final || failures >= patience.tries) throw error;
        await wait(patience.waitMs * Math.max(1, failures));
      }
    }
  });
}

/** Adds what [url] sends to [partial], which has the first [had] bytes. Rejects if nothing comes for [stallMs]. */
async function receive(url: string, partial: string, had: number, stallMs: number): Promise<void> {
  const stalled = new AbortController();
  const timer = setTimeout(() => stalled.abort(new Error(`${url} stopped sending`)), stallMs);
  try {
    // Not compressed, or the range would be of the compressed file.
    const reply = await fetch(url, { signal: stalled.signal, headers: had ? { range: `bytes=${had}-`, "accept-encoding": "identity" } : {} });
    const failed = `Couldn't download ${url}: HTTP ${reply.status}`;
    // Worth another try: it's busy or broken, or wants us to slow down. Anything else it would only say again.
    if (reply.status >= 500 || reply.status === 429 || reply.status === 408) throw new Error(failed);
    if (!reply.ok || !reply.body) throw new Final(failed);
    // A server that doesn't do ranges sends the whole file again.
    const more = reply.status === 206;
    if (more && !reply.headers.get("content-range")?.startsWith(`bytes ${had}-`)) throw new Final(`${url} sent a different part than asked for`);
    const file = createWriteStream(partial, { flags: more ? "a" : "w" });
    try {
      await pipeline(
        Readable.fromWeb(reply.body as ReadableStream),
        async function* (chunks: AsyncIterable<Uint8Array>) {
          for await (const chunk of chunks) {
            timer.refresh();
            yield chunk;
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
 * was made is there for the next [make] to carry on from.
 */
export function madeOnce(target: string, make: (partial: string) => Promise<void>): Promise<void> {
  return shared(target, async () => {
    if (existsSync(target)) return;
    const partial = await claim(target);
    await make(partial);
    await rename(partial, target).catch(async (error) => {
      if (!existsSync(target)) throw error;
      await rm(partial, { recursive: true, force: true });
    });
  });
}
