/** Where the workers' sources and the models live, and fetching what isn't there yet. */
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream } from "node:stream/web";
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

/** Downloads [url] to [path], checking its [size] and [sha256] when they're known. Leaves nothing behind if it fails. */
export async function download(url: string, path: string, expected: { size?: number; sha256?: string } = {}): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const partial = `${path}.${process.pid}.partial`;
  try {
    const reply = await fetch(url);
    if (!reply.ok || !reply.body) throw new Error(`Couldn't download ${url}: HTTP ${reply.status}`);
    await pipeline(Readable.fromWeb(reply.body as ReadableStream), createWriteStream(partial));
    if (expected.size !== undefined && (await stat(partial)).size !== expected.size) throw new Error(`${url} didn't download whole`);
    if (expected.sha256 && (await digest(partial)) !== expected.sha256) throw new Error(`${url} isn't the file expected`);
    await rename(partial, path);
  } finally {
    await rm(partial, { force: true });
  }
}

/**
 * Makes [target], a file or folder, with [make], which gets a private path to make it at. Renamed into place, so
 * nobody sees half of it, and another process that got there first is left to win.
 */
export async function madeOnce(target: string, make: (partial: string) => Promise<void>): Promise<void> {
  if (existsSync(target)) return;
  await mkdir(dirname(target), { recursive: true });
  const partial = `${target}.${process.pid}.partial`;
  try {
    await make(partial);
    await rename(partial, target).catch((error) => {
      if (!existsSync(target)) throw error;
    });
  } finally {
    await rm(partial, { recursive: true, force: true });
  }
}
