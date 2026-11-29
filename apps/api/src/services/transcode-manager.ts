import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import type { FastifyBaseLogger } from "fastify";
import { encoderLabel, keyframeAtOrBefore, startHls, type HwAccel } from "@hivelive/media";
import type { Hardware } from "./hardware.js";
import { API_PREFIX, type MediaProbe, type PlaybackDecision, type StreamSessionView } from "@hivelive/shared";
import { HttpError } from "../lib/errors.js";

interface Session {
  id: string;
  userId: string;
  mediaFileId: string;
  dir: string;
  proc: ChildProcess | null;
  view: StreamSessionView;
  lastAccess: number;
  /** null while running; the exit code once FFmpeg finished. */
  exitCode: number | null;
  stderrTail: string;
  /** How long a request waits for FFmpeg to write a file. */
  waitMs: number;
}

interface CreateOptions {
  userId: string;
  mediaFileId: string;
  path: string;
  probe: MediaProbe;
  decision: PlaybackDecision;
  startSecs: number;
  /** Longer for slow sources, such as a torrent that's still downloading. Default 30 s. */
  waitMs?: number;
}

const FILE_NAME = /^(index\.m3u8|init\.mp4|seg_\d{5}\.m4s)$/;
/** Stop FFmpeg (but keep what it wrote) when nobody has asked for this stream in a while... */
const STOP_IDLE_MS = 2 * 60_000;
/** ...and delete the session's files after longer. */
const DELETE_IDLE_MS = 30 * 60_000;

/**
 * Where to tell FFmpeg to seek so a copied stream starts at `keyframe`. FFmpeg seeks about 0.13 s (3/23 s)
 * before the requested time in files with B-frames, so asking for the keyframe itself (or just past it)
 * lands on the previous one, up to a whole GOP early. 0.2 s past it is safe.
 */
export function copySeekTarget(requested: number, keyframe: number, copy: boolean): number {
  if (!copy || keyframe <= 0) return requested;
  return Math.max(requested, keyframe + 0.2);
}

/**
 * On-the-fly HLS conversions (blueprint §8.1/§8.3). Each session is one FFmpeg process writing an EVENT
 * playlist + fMP4 segments into the cache. Sessions belong to the user who started them; a new session for
 * the same file (e.g. after seeking past what's converted) replaces the old one.
 */
export class TranscodeManager {
  private readonly sessions = new Map<string, Session>();
  /**
   * Conversions being set up (probing keyframes, spawning FFmpeg), by user and file. They hold a slot, so
   * requests arriving together can't overshoot the limit. A newer request for the same user and file takes
   * over the slot, and the older one gives up.
   */
  private readonly starting = new Map<string, symbol>();
  private readonly reaper: NodeJS.Timeout;

  constructor(
    private readonly deps: { cacheRoot: string; maxSessions: number; log: FastifyBaseLogger; hardware?: Hardware },
  ) {
    this.reaper = setInterval(() => void this.reap(), 10_000);
    this.reaper.unref();
  }

  private running(): Session[] {
    return [...this.sessions.values()].filter((s) => s.proc && s.exitCode === null);
  }

  async create(opts: CreateOptions): Promise<StreamSessionView> {
    // Everything up to the reservation is synchronous: two requests can't both see a free slot.
    const key = `${opts.userId}:${opts.mediaFileId}`;
    const token = Symbol(key);
    // One stream per user and file: replace an older one (seeking, switching audio).
    const stopping = [...this.sessions.values()]
      .filter((s) => s.userId === opts.userId && s.mediaFileId === opts.mediaFileId)
      .map((s) => this.destroy(s.id));
    const otherStarting = this.starting.size - (this.starting.has(key) ? 1 : 0);
    if (this.running().length + otherStarting >= this.deps.maxSessions) {
      const idle = this.running().sort((a, b) => a.lastAccess - b.lastAccess)[0];
      if (!idle || Date.now() - idle.lastAccess < 15_000) {
        throw new HttpError(503, "TOO_MANY_STREAMS", "The server is already converting as many videos as it can. Try again shortly.");
      }
      stopping.push(this.destroy(idle.id));
    }
    this.starting.set(key, token);
    try {
      return await this.start(opts, key, token, stopping);
    } finally {
      if (this.starting.get(key) === token) this.starting.delete(key);
    }
  }

  private async start(
    opts: CreateOptions,
    key: string,
    token: symbol,
    stopping: Promise<void>[],
  ): Promise<StreamSessionView> {
    const replaced = () => {
      if (this.starting.get(key) !== token) {
        throw new HttpError(409, "STREAM_REPLACED", "A newer stream of this file was started");
      }
    };
    await Promise.all(stopping);
    replaced();

    // A copied video stream can only start on a keyframe; tell the player exactly where.
    const startSecs =
      opts.decision.video === "copy" && opts.probe.video
        ? await keyframeAtOrBefore(opts.path, opts.startSecs, opts.probe.video.index)
        : opts.startSecs;

    const id = randomBytes(9).toString("base64url");
    const dir = join(this.deps.cacheRoot, "transcode", id);
    const transcoding = opts.decision.video !== "copy";
    const hw = transcoding ? ((await this.deps.hardware?.current()) ?? null) : null;
    replaced();
    const spawn = (withHw: HwAccel | null) =>
      startHls({
        input: opts.path,
        outDir: dir,
        startSecs: copySeekTarget(opts.startSecs, startSecs, opts.decision.video === "copy"),
        decision: opts.decision,
        video: opts.probe.video,
        hw: withHw,
      });
    const proc = await spawn(hw);
    if (this.starting.get(key) !== token) {
      void stopProcess(proc).then(() => removeDir(dir));
      replaced();
    }
    const view: StreamSessionView = {
      id,
      mode: opts.decision.mode === "transcode" ? "transcode" : "remux",
      playlistUrl: `${API_PREFIX}/stream/sessions/${id}/index.m3u8`,
      startSecs,
      reasons: opts.decision.reasons,
      encoder: transcoding ? encoderLabel(hw) : null,
    };
    const session: Session = { id, userId: opts.userId, mediaFileId: opts.mediaFileId, dir, proc, view, lastAccess: Date.now(), exitCode: null, stderrTail: "", waitMs: opts.waitMs ?? 30_000 };

    const watch = (p: ChildProcess, usedHw: HwAccel | null) => {
      p.stderr?.on("data", (d: Buffer) => (session.stderrTail = (session.stderrTail + d.toString()).slice(-2000)));
      p.on("exit", (code) => {
        if (session.proc !== p) return; // replaced or destroyed
        const failed = code !== 0 && code !== null;
        // The GPU couldn't do it (driver, codec, memory): convert in software instead, same session.
        if (failed && usedHw && !existsSync(join(dir, "index.m3u8")) && this.sessions.get(id) === session) {
          const reason = session.stderrTail.trim().split("\n").at(-1) ?? `exit code ${code}`;
          this.deps.hardware?.failed(usedHw, reason);
          session.stderrTail = "";
          view.encoder = encoderLabel(null);
          void spawn(null).then(
            (next) => {
              if (this.sessions.get(id) !== session) return void next.kill("SIGKILL");
              session.proc = next;
              watch(next, null);
            },
            (err: Error) => {
              session.exitCode = -1;
              session.stderrTail = err.message;
            },
          );
          return;
        }
        if (!failed && usedHw) this.deps.hardware?.succeeded();
        session.exitCode = code ?? -1;
        session.proc = null;
        if (failed) this.deps.log.warn(`FFmpeg session ${id} exited with ${code}: ${session.stderrTail.trim()}`);
      });
      p.on("error", (err) => {
        session.exitCode = -1;
        session.stderrTail = err.message;
      });
    };
    watch(proc, hw);
    this.sessions.set(id, session);
    this.deps.log.info(
      `Stream ${id}: ${view.mode} of ${opts.path} from ${startSecs.toFixed(1)}s (${opts.decision.reasons.join("; ")})${view.encoder ? ` with ${view.encoder}` : ""}`,
    );
    return view;
  }

  /** A playlist/segment of a session, waiting briefly for FFmpeg to produce it. */
  async file(id: string, name: string, userId: string): Promise<{ path: string; contentType: string; cacheable: boolean }> {
    const s = this.sessions.get(id);
    if (!s || s.userId !== userId) throw new HttpError(404, "NO_SUCH_STREAM", "That stream has ended. Reload the player.");
    if (!FILE_NAME.test(name)) throw new HttpError(404, "NOT_FOUND", "No such stream file");
    s.lastAccess = Date.now();
    const path = join(s.dir, name);

    const deadline = Date.now() + s.waitMs;
    while (!existsSync(path)) {
      if (s.exitCode !== null && s.exitCode !== 0) {
        throw new HttpError(500, "CONVERSION_FAILED", `Converting this file failed: ${s.stderrTail.trim().split("\n").at(-1) ?? "unknown error"}`);
      }
      // Finished cleanly (or stopped for being idle) without this file: it isn't coming.
      if (s.exitCode !== null || Date.now() > deadline) {
        throw new HttpError(404, "SEGMENT_UNAVAILABLE", "That part of the stream isn't available. Seeking restarts it.");
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    const contentType = name.endsWith(".m3u8") ? "application/vnd.apple.mpegurl" : "video/mp4";
    return { path, contentType, cacheable: !name.endsWith(".m3u8") };
  }

  async destroy(id: string, userId?: string): Promise<void> {
    const s = this.sessions.get(id);
    if (!s || (userId && s.userId !== userId)) return;
    this.sessions.delete(id);
    // Windows keeps FFmpeg's files open until it has exited: wait for that, then delete.
    await stopProcess(s.proc);
    await removeDir(s.dir);
  }

  /** Stops every session of a file (or preview), e.g. when the preview ends. */
  async destroyFor(mediaFileId: string): Promise<void> {
    await Promise.all([...this.sessions.values()].filter((s) => s.mediaFileId === mediaFileId).map((s) => this.destroy(s.id)));
  }

  private async reap(): Promise<void> {
    const now = Date.now();
    for (const s of [...this.sessions.values()]) {
      const idle = now - s.lastAccess;
      if (idle > DELETE_IDLE_MS) await this.destroy(s.id);
      else if (idle > STOP_IDLE_MS && s.proc) {
        this.deps.log.info(`Stream ${s.id} idle; stopping FFmpeg`);
        s.proc.kill("SIGKILL");
      }
    }
  }

  async closeAll(): Promise<void> {
    clearInterval(this.reaper);
    await Promise.all([...this.sessions.keys()].map((id) => this.destroy(id)));
  }

  /** For tests and the admin view. */
  count(): number {
    return this.sessions.size;
  }
}

/** Stops FFmpeg and waits (up to 5 s) until it has exited, so its files can be deleted. */
async function stopProcess(proc: ChildProcess | null): Promise<void> {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return;
  const exited = new Promise<void>((resolve) => proc.once("exit", () => resolve()));
  proc.kill("SIGKILL");
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([exited, new Promise<void>((resolve) => (timer = setTimeout(resolve, 5_000)))]);
  clearTimeout(timer);
}

/** Deletes a conversion's folder, retrying while Windows still has a file in it open (EBUSY, EPERM). */
function removeDir(dir: string): Promise<void> {
  return rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {});
}
