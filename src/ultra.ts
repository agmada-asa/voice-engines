/**
 * Parakeet Ultra: speech to text on an Apple silicon Mac's Neural Engine, in about 50 ms for a sentence.
 *
 * Moondream's model runs through FluidAudio in a small Swift worker (workers/ultra-worker) that's built here, which
 * needs Xcode's command line tools, and kept loaded between requests. This never falls back itself: Recognizer asks
 * Whisper when it isn't installed, fails, or isn't sure of its words.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dataDir, digest, download, madeOnce, tidy, WORKERS } from "./files.ts";
import { LineWorker, WorkerError, type Log } from "./line-worker.ts";
import type { Heard, HearOptions, Segment } from "./recognizer.ts";

/** The worker's Swift package, and the files that make a version of it: a change to any builds it again. */
const SOURCE = join(WORKERS, "ultra-worker");
const SOURCES = ["Package.swift", "Package.resolved", "Sources/main.swift"];
/** The model's Hugging Face repo, at the version that was tested. */
const REPO = "FluidInference/parakeet-ultra-coreml";
const REVISION = "95eaa59a39d4394f047a4dc5cce480388a60d1b6";
/** The parts of the repo the worker loads. */
const PARTS = /^(?:Preprocessor|Encoder|Decoder|JointDecisionv3)\.mlmodelc\/|^parakeet_v3_vocab\.json$|^parakeet_vocab\.json$/;
/** A first build fetches FluidAudio and compiles it: two minutes at full speed, much longer in the background. */
const BUILD_MS = 60 * 60_000;
/**
 * Loading takes about 0.2 s, but the first time macOS also prepares the model for the Neural Engine: 12 s on a quiet
 * Mac, over a minute on a busy one, and ending it early means starting that again.
 */
const LOAD_MS = 5 * 60_000;

/** The languages Ultra was trained on, as ISO 639-1 codes. */
export const ULTRA_LANGUAGES: ReadonlySet<string> = new Set([
  "en", "de", "fr", "es", "it", "pt", "ru", "uk", "hr", "sl", "lv", "lt", "et", "fi", "sv", "da", "nl", "pl", "cs", "sk", "hu", "ro", "bg", "el", "mt",
]);

export class Ultra {
  private readonly dir: string;
  private readonly log: Log;
  private readonly worker: LineWorker;
  private installing?: Promise<boolean>;

  /** [dir] is where the model and the built worker are kept: the library's shared folder by default. */
  constructor({ dir = join(dataDir(), "ultra"), log = () => {}, idleMs = 10 * 60_000 }: { dir?: string; log?: Log; idleMs?: number } = {}) {
    this.dir = dir;
    this.log = log;
    this.worker = new LineWorker({
      name: "Parakeet Ultra",
      spawn: () => {
        const at = this.places();
        if (!existsSync(at.worker) || !existsSync(at.model)) throw new WorkerError("missing", "Parakeet Ultra isn't installed.");
        // Up to 600 MB for each time an app quit during the download, and nothing else would look for it now.
        void Promise.all([tidy(at.model), tidy(at.worker)]).catch(() => {});
        return spawn(at.worker, [at.model]);
      },
      loadMs: LOAD_MS,
      idleMs,
      restMs: 60_000,
      log,
    });
  }

  /** Whether this machine can run it at all. */
  static get supported(): boolean {
    return process.platform === "darwin" && process.arch === "arm64";
  }

  get installed(): boolean {
    if (!Ultra.supported) return false;
    const at = this.places();
    return existsSync(at.worker) && existsSync(at.model);
  }

  get loaded(): boolean {
    return this.worker.loaded;
  }

  /**
   * Downloads the model (about 600 MB) and builds the worker if this version's aren't there yet. Takes minutes the
   * first time and only a moment after. False, with the reason logged, if it can't be done; asking again later carries
   * on from what had downloaded.
   */
  install(): Promise<boolean> {
    if (this.installed) return Promise.resolve(true);
    if (!Ultra.supported) return Promise.resolve(false);
    this.installing ??= (async () => {
      const at = this.places();
      // Asked first: without the tools, xcrun puts up a window offering to install them, after a 600 MB download.
      if (!existsSync(at.worker)) await run("xcode-select", ["-p"]);
      await madeOnce(at.model, downloadModel);
      await madeOnce(at.worker, build);
      return true;
    })()
      .catch((error: unknown) => {
        this.log(`no Parakeet Ultra: ${error instanceof Error ? error.message : String(error)}`);
        return false;
      })
      .finally(() => (this.installing = undefined));
    return this.installing;
  }

  /** Loads the model. True once it's ready for audio; false if it isn't installed, or isn't ready within [loadMs]. */
  async warm(loadMs?: number): Promise<boolean> {
    return this.worker.warm(loadMs).then(() => true, () => false);
  }

  /** What was said in the raw 16 kHz, 16-bit mono samples at [path]. Rejects with a WorkerError if it can't say. */
  async hear(path: string, { segments, language }: HearOptions, ms: number, loadMs?: number): Promise<Heard & { confidence: number }> {
    const reply = await this.worker.ask({ path, segments, language }, ms, loadMs);
    return {
      text: String(reply.text ?? ""),
      language: reply.language as string | undefined,
      confidence: Number(reply.confidence ?? 0),
      segments: reply.segments as Segment[] | undefined,
    };
  }

  stop(): Promise<void> {
    return this.worker.stop();
  }

  killNow(): void {
    this.worker.killNow();
  }

  /** Where this version of the worker and model go, whether or not they're there yet. */
  private places(): { worker: string; model: string } {
    return { worker: join(this.dir, `ultra-worker-${version()}`), model: join(this.dir, `parakeet-ultra-${REVISION.slice(0, 12)}`) };
  }
}

let hashed: string | undefined;

/** The version of the worker these sources make. */
function version(): string {
  if (hashed) return hashed;
  const hash = createHash("sha256");
  for (const name of SOURCES) hash.update(readFileSync(join(SOURCE, name)));
  return (hashed = hash.digest("hex").slice(0, 12));
}

/** Builds the worker into [target], in a temporary folder so the package's own is never written to. */
async function build(target: string): Promise<void> {
  const scratch = await mkdtemp(join(tmpdir(), "voice-engines-ultra-"));
  try {
    // In the background and two files at a time: at full speed this makes the Mac hard to use.
    await run("taskpolicy", ["-b", "xcrun", "swift", "build", "--jobs", "2", "-c", "release", "--package-path", SOURCE, "--scratch-path", scratch, "--force-resolved-versions"]);
    await copyFile(join(scratch, "release", "ultra-worker"), target);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/**
 * Downloads the model into the folder [target], checking every file's size, and its hash where the repo gives one.
 * What an earlier try left there is kept.
 */
async function downloadModel(target: string): Promise<void> {
  const listing = await fetch(`https://huggingface.co/api/models/${REPO}/tree/${REVISION}?recursive=true`);
  if (!listing.ok) throw new Error(`couldn't list the model: HTTP ${listing.status}`);
  const files = ((await listing.json()) as { type: string; path: string; size: number; lfs?: { oid: string } }[])
    .filter((file) => file.type === "file" && PARTS.test(file.path) && !file.path.split("/").includes(".."));
  if (!files.some((file) => file.path.startsWith("Encoder"))) throw new Error("the model's files aren't where they were");
  for (const file of files) {
    const path = join(target, file.path);
    // Whole from a try that didn't finish. Hashed again, since a crash can lose what was written.
    if (file.lfs && existsSync(path) && (await digest(path).catch(() => "")) === file.lfs.oid) continue;
    await download(`https://huggingface.co/${REPO}/resolve/${REVISION}/${file.path}`, path, { size: file.size, sha256: file.lfs?.oid });
  }
}

/** Runs [command] quietly; rejects with the end of what it printed if it fails or takes too long. */
function run(command: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let printed = "";
    const keep = (chunk: Buffer) => (printed = (printed + chunk).slice(-2000));
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const timer = setTimeout(() => child.kill("SIGKILL"), BUILD_MS);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`${command} failed (${code ?? "killed"}): ${printed.trim().split("\n").slice(-3).join(" ")}`));
    });
  });
}
