// The computer's journal: what the person showed in an app of a Mac (recording.ts), one JSON file per demonstration
// plus the pictures of the places they framed. Kept 30 days and at most 500 recordings, in the plugin's data on the
// hub. It is what a skill is written from. What the person does while an agent works (a takeover) is never kept here:
// it only reaches that agent as a hint.

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Recording } from "./recording.ts";

const DAY = 86_400_000;

export interface RecordingSummary {
  id: string;
  kind: Recording["kind"];
  goal?: string;
  /** The app's name. */
  app: string;
  machineName: string;
  startedAt: number;
  endedAt: number;
  steps: number;
}

const dayOf = (at: number) => new Date(at).toDateString();

export class Journal {
  readonly dir: string;
  private now: () => number;
  private maxAgeMs: number;
  private max: number;
  private seq = 0;

  constructor(o: { dir: string; now?: () => number; maxAgeDays?: number; max?: number }) {
    this.dir = o.dir;
    this.now = o.now ?? Date.now;
    this.maxAgeMs = (o.maxAgeDays ?? 30) * DAY;
    this.max = o.max ?? 500;
  }

  newId(): string {
    return `rec-${this.now().toString(36)}${(++this.seq).toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  }

  private file(id: string): string {
    if (!/^rec-[a-z0-9]+$/.test(id)) throw new Error(`bad recording id ${id}`);
    return join(this.dir, `${id}.json`);
  }

  save(r: Recording): void {
    const file = this.file(r.id);
    mkdirSync(this.dir, { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify(r), { mode: 0o600 });
    renameSync(tmp, file);
    this.prune();
  }

  /**
   * A picture that goes with recording `id` (a place the person framed), under the name the Mac gave it ("3.jpg"):
   * its file name next to the recording, which is what the step then names.
   */
  writeImage(id: string, name: string, data: Buffer): string {
    this.file(id);
    if (!/^[a-z0-9_-]{1,40}\.jpg$/i.test(name)) throw new Error(`bad picture name ${name}`);
    mkdirSync(this.dir, { recursive: true });
    const file = `${id}-${name}`;
    writeFileSync(join(this.dir, file), data, { mode: 0o600 });
    return file;
  }

  get(id: string): Recording | undefined {
    try {
      return JSON.parse(readFileSync(this.file(id), "utf8")) as Recording;
    } catch {
      return undefined;
    }
  }

  /** The pictures of recording `id`: absolute paths, in the order the person framed them. */
  images(id: string): string[] {
    this.file(id);
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir)
      .filter((f) => f.startsWith(`${id}-`) && f.endsWith(".jpg"))
      .sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
      .map((f) => join(this.dir, f));
  }

  private all(): Recording[] {
    if (!existsSync(this.dir)) return [];
    const out: Recording[] = [];
    for (const f of readdirSync(this.dir)) {
      if (!/^rec-[a-z0-9]+\.json$/.test(f)) continue;
      const r = this.get(f.slice(0, -5));
      if (r) out.push(r);
    }
    return out.sort((a, b) => b.startedAt - a.startedAt);
  }

  list(limit = 30): RecordingSummary[] {
    return this.all()
      .slice(0, limit)
      .map((r) => ({ id: r.id, kind: r.kind, ...(r.goal ? { goal: r.goal } : {}), app: r.app.name, machineName: r.machineName, startedAt: r.startedAt, endedAt: r.endedAt, steps: r.steps.length }));
  }

  private remove(id: string): void {
    rmSync(this.file(id), { force: true });
    for (const img of this.images(id)) rmSync(img, { force: true });
  }

  /** Forget one recording, today's, or all of them. Returns how many went. */
  forget(what: { id: string } | { day: "today" | "all" }): number {
    if ("id" in what) {
      const had = !!this.get(what.id);
      // Pictures of a recording that never got saved go too.
      this.remove(what.id);
      return had ? 1 : 0;
    }
    const today = dayOf(this.now());
    const gone = this.all().filter((r) => what.day === "all" || dayOf(r.startedAt) === today);
    for (const r of gone) this.remove(r.id);
    return gone.length;
  }

  /** Older than 30 days, or beyond the newest 500, goes (pictures included). */
  prune(): void {
    const cutoff = this.now() - this.maxAgeMs;
    this.all().forEach((r, i) => {
      if (i >= this.max || r.endedAt < cutoff) this.remove(r.id);
    });
    // A picture whose recording never got saved goes after a day.
    if (!existsSync(this.dir)) return;
    for (const f of readdirSync(this.dir)) {
      const m = /^(rec-[a-z0-9]+)-[a-z0-9_-]+\.jpg$/i.exec(f);
      if (m && !existsSync(this.file(m[1])) && statSync(join(this.dir, f)).mtimeMs < this.now() - DAY) rmSync(join(this.dir, f), { force: true });
    }
  }
}
