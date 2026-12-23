/**
 * One long-lived local model process, talked to in JSON lines.
 *
 * Every model here runs the same way: a worker that takes a while to load, says `{"ready": true}`, then answers
 * requests by id. LineWorker starts it when it's first needed, shares that start between callers, gives each request a
 * deadline, unloads the model after a while with nothing asked of it, and starts a fresh process after a failure. It
 * knows nothing about speech.
 */
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";

/** Why a worker couldn't answer: it isn't installed, is still loading, ran out of time, stopped, or said no. */
export type WorkerFailure = "missing" | "loading" | "timeout" | "stopped" | "failed";

/** A worker that couldn't answer, with a reason a host can act on. */
export class WorkerError extends Error {
  readonly kind: WorkerFailure;

  constructor(kind: WorkerFailure, message: string) {
    super(message);
    this.name = "WorkerError";
    this.kind = kind;
  }
}

/** Where a worker's own diagnostics go. They never hold anyone's words. */
export type Log = (message: string) => void;

export interface LineWorkerOptions {
  /** What errors call it: "Whisper". */
  name: string;
  /** Starts the process. Throw a WorkerError "missing" if it isn't installed. */
  spawn: () => ChildProcessWithoutNullStreams;
  /** Longest a start may take before the process counts as stuck. */
  loadMs: number;
  /** The process is closed after this long with nothing asked of it. */
  idleMs: number;
  /** After it breaks it's left alone this long, so a broken worker doesn't hold up every request. None by default. */
  restMs?: number;
  /** How long it gets to exit when asked before it's killed. */
  graceMs?: number;
  log?: Log;
}

/** Someone waiting for a line. */
interface Waiting {
  resolve(reply: Record<string, unknown>): void;
  reject(error: Error): void;
}

/** One process, from its start to its exit. Lines and timers of an old one never touch its replacement. */
interface Session {
  child: ChildProcessWithoutNullStreams;
  /** Settles once the model is loaded, or the process is gone. */
  ready: Promise<void>;
  loaded: boolean;
  startedAt: number;
  waiting: Map<string, Waiting>;
  /** Settles when the process has exited. */
  exited: Promise<void>;
  /** The end of what it wrote to stderr, for the error if it dies. */
  stderr: string;
}

export class LineWorker {
  private readonly options: Required<LineWorkerOptions>;
  private session?: Session;
  /** Every process that hasn't exited, for killNow. */
  private readonly alive = new Set<Session>();
  private idle?: NodeJS.Timeout;
  private restUntil = 0;

  constructor(options: LineWorkerOptions) {
    // Not spread over the defaults: an option passed on as undefined would replace its default with nothing.
    this.options = { ...options, restMs: options.restMs ?? 0, graceMs: options.graceMs ?? 2_000, log: options.log ?? (() => {}) };
  }

  /** Whether the model is loaded and taking requests. */
  get loaded(): boolean {
    return this.session?.loaded === true;
  }

  /** Whether anything is being worked on. */
  get busy(): boolean {
    return (this.session?.waiting.size ?? 0) > 0;
  }

  /**
   * Starts the process if it isn't running and waits for its model, for up to [loadMs] from when it was started. Rejects
   * with a "loading" WorkerError if that passes, while it carries on loading for the next caller.
   */
  async warm(loadMs = this.options.loadMs): Promise<void> {
    this.used();
    await this.ready(await this.start(), loadMs);
  }

  /**
   * Sends [request] and resolves to its reply. It gets [ms] once the model is loaded, and the model up to [loadMs]. A
   * worker that doesn't answer in time is stuck, so it's killed, and anything else waiting on it fails too.
   */
  async ask(request: Record<string, unknown>, ms: number, loadMs = this.options.loadMs): Promise<Record<string, unknown>> {
    this.used();
    const session = await this.start();
    await this.ready(session, loadMs);
    const id = randomUUID();
    const reply = new Promise<Record<string, unknown>>((resolve, reject) => session.waiting.set(id, { resolve, reject }));
    session.child.stdin.write(`${JSON.stringify({ ...request, id })}\n`);
    const timer = setTimeout(() => {
      const waiting = session.waiting.get(id);
      session.waiting.delete(id);
      waiting?.reject(new WorkerError("timeout", `${this.options.name} didn't answer in time.`));
      this.broke();
      this.drop(session, `${this.options.name} was restarted.`);
    }, ms);
    try {
      return await reply;
    } finally {
      clearTimeout(timer);
      this.used();
    }
  }

  /** Closes the process once it has answered what it was asked, or kills it if it won't go. */
  async stop(): Promise<void> {
    clearTimeout(this.idle);
    const session = this.session;
    // Forgotten first, so a request that comes as it exits starts a new one.
    this.session = undefined;
    if (session) await this.close(session);
  }

  /** Kills every process at once, for when the host itself is exiting. */
  killNow(): void {
    for (const session of this.alive) session.child.kill("SIGKILL");
  }

  /** The running process, or a new one once any old one has let go of its memory. */
  private async start(): Promise<Session> {
    if (this.session) return this.session;
    if (Date.now() < this.restUntil) throw new WorkerError("stopped", `${this.options.name} stopped a moment ago.`);
    if (this.alive.size) await Promise.all([...this.alive].map((session) => session.exited));
    // Another request can have started it meanwhile.
    return this.session ?? this.launch();
  }

  private launch(): Session {
    const { name, log } = this.options;
    const child = this.options.spawn();
    let began!: () => void;
    let failed!: (error: Error) => void;
    let gone!: () => void;
    const ready = new Promise<void>((resolve, reject) => ([began, failed] = [resolve, reject]));
    // Whoever waits for it hears about a failure; with nobody waiting it isn't an unhandled one.
    ready.catch(() => {});
    const session: Session = {
      child, ready, loaded: false, startedAt: Date.now(), waiting: new Map(), stderr: "",
      exited: new Promise((resolve) => (gone = resolve)),
    };
    this.session = session;
    this.alive.add(session);

    const slow = setTimeout(() => broken(new WorkerError("loading", `${name} took too long to load.`)), this.options.loadMs);
    /** It failed to load, or died under a request: whoever's waiting is told, and it's left alone for a while. */
    const broken = (error: Error) => {
      clearTimeout(slow);
      if (this.session === session) {
        this.broke();
        log(error.message);
      }
      failed(error);
      this.drop(session, error.message);
    };
    child.on("error", (error: NodeJS.ErrnoException) => {
      const missing = error.code === "ENOENT";
      broken(new WorkerError(missing ? "missing" : "stopped", missing ? `${name} isn't installed.` : `${name} couldn't start: ${error.message}`));
      // A process that never started never exits.
      if (!child.pid) {
        this.alive.delete(session);
        gone();
      }
    });
    child.on("exit", (code, signal) => {
      this.alive.delete(session);
      gone();
      const why = session.stderr.trim().split("\n").at(-1);
      const error = new WorkerError("stopped", `${name} stopped (${signal ?? code ?? "unknown"})${why ? `: ${why}` : "."}`);
      // Asked to go, it has already been forgotten: only what it left unanswered needs telling.
      if (this.session === session) broken(error);
      clearTimeout(slow);
      failed(error);
      this.drop(session, error.message);
    });
    child.stdin.on("error", () => {});
    child.stderr.on("data", (chunk: Buffer) => (session.stderr = `${session.stderr}${chunk}`.slice(-4_000)));
    createInterface({ input: child.stdout }).on("line", (line) => {
      let reply: Record<string, unknown>;
      try {
        reply = JSON.parse(line) as Record<string, unknown>;
      } catch {
        return;
      }
      if (!session.loaded) {
        if (reply.ready === true) {
          clearTimeout(slow);
          session.loaded = true;
          began();
        } else if (reply.ready === false) broken(new WorkerError("failed", `${name} couldn't load: ${reply.error ?? "unknown error"}`));
        return;
      }
      const waiting = session.waiting.get(String(reply.id));
      session.waiting.delete(String(reply.id));
      if (reply.error !== undefined) waiting?.reject(new WorkerError("failed", String(reply.error)));
      else waiting?.resolve(reply);
    });
    return session;
  }

  /** Waits for [session]'s model, up to [loadMs] from its start, so requests during a long load don't each wait anew. */
  private async ready(session: Session, loadMs: number): Promise<void> {
    if (session.loaded) return;
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new WorkerError("loading", `${this.options.name} is still loading.`)),
        Math.max(0, session.startedAt + loadMs - Date.now()),
      );
    });
    try {
      await Promise.race([session.ready, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  private broke() {
    this.restUntil = Date.now() + this.options.restMs;
  }

  /** Ends the process and fails what it hadn't answered. */
  private drop(session: Session, why: string) {
    if (this.session === session) this.session = undefined;
    for (const waiting of session.waiting.values()) waiting.reject(new WorkerError("stopped", why));
    session.waiting.clear();
    if (this.alive.has(session)) session.child.kill("SIGKILL");
  }

  /** Lets the process finish and exit, and kills it if it hasn't within the grace period. */
  private async close(session: Session): Promise<void> {
    session.child.stdin.end();
    const timer = setTimeout(() => session.child.kill("SIGKILL"), this.options.graceMs);
    await session.exited;
    clearTimeout(timer);
  }

  /** Puts off closing the process: it goes once nothing has been asked of it for a while. */
  private used() {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => (this.busy || (this.session && !this.session.loaded) ? this.used() : void this.stop()), this.options.idleMs);
    this.idle.unref();
  }
}
