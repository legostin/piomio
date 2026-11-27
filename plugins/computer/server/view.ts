// The live view's backend: who works where and what they do now, the app's window as pictures while someone watches,
// and the person's switches — pause, stop, and taking the app over from wherever they are.

import type { ComputerPicture } from "@piomio/shared";
import { Engine, ToolError, type Host, type Session } from "./engine.ts";

/** A viewer says it is watching every 20 s; it counts for this long. */
export const WATCH_TTL_MS = 30_000;
/** At most one picture this often. */
const FRAME_INTERVAL_MS = 200;
const FRAME_SIDE = 1280;
/** The screen has no "changed" signal: looked at this often while it is handed over. */
const SCREEN_INTERVAL_MS = 500;

interface Watcher {
  until: number;
  session?: string;
}

export interface SessionView {
  id: string;
  agentId: string;
  agentName: string;
  machine: string;
  machineName: string;
  app: string;
  appName: string;
  busy?: string;
  paused: boolean;
  stopped: boolean;
  control: boolean;
  screen: boolean;
  readOnly: boolean;
  /** The person is in the app on the Mac itself. */
  person: boolean;
}

export class View {
  private engine: Engine;
  private host: Host;
  private watchers = new Map<string, Watcher>();
  private pumps = new Set<string>();
  private stateTimer: ReturnType<typeof setTimeout> | undefined;
  private lastActivity = "";
  private inputs: Promise<void> = Promise.resolve();
  private disposed = false;

  constructor(engine: Engine, host: Host) {
    this.engine = engine;
    this.host = host;
    engine.onChange = () => this.changed();
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.stateTimer);
    this.watchers.clear();
  }

  /** The session shown when a viewer names none: the one used last. */
  current(): Session | undefined {
    let cur: Session | undefined;
    // Of two used in the same moment, the one that began later.
    for (const s of this.engine.sessions.values()) if (!cur || s.lastUsed >= cur.lastUsed) cur = s;
    return cur;
  }

  private watching(): boolean {
    const now = this.engine.now();
    for (const [id, w] of this.watchers) if (w.until <= now) this.watchers.delete(id);
    return this.watchers.size > 0;
  }

  /** The sessions some viewer looks at now. */
  private watched(): Session[] {
    if (!this.watching()) return [];
    const cur = this.current();
    const ids = new Set([...this.watchers.values()].map((w) => w.session ?? cur?.id).filter((id): id is string => !!id));
    return [...ids].flatMap((id) => this.engine.sessions.get(id) ?? []);
  }

  private view(s: Session): SessionView {
    const now = this.engine.now();
    return {
      id: s.id,
      agentId: s.agentId,
      agentName: s.agentName,
      machine: s.machine,
      machineName: s.machineName,
      app: s.app,
      appName: s.appName,
      ...(s.busy ? { busy: s.busy } : {}),
      paused: s.paused,
      stopped: now < s.stoppedUntil,
      control: s.control,
      screen: s.screen,
      readOnly: s.readOnly,
      person: now - s.personAt < 3_000,
    };
  }

  state(): { sessions: SessionView[]; current?: string } {
    const cur = this.current();
    return { sessions: [...this.engine.sessions.values()].map((s) => this.view(s)), ...(cur ? { current: cur.id } : {}) };
  }

  /** Something changed: the title bar hears at once (when it differs), viewers a moment later. */
  private changed(): void {
    if (this.disposed) return;
    const cur = this.current();
    const v = cur ? this.view(cur) : undefined;
    const activity = {
      running: !!v,
      ...(v ? { busy: v.busy, agentId: v.agentId, app: v.appName, machine: v.machineName, control: v.control, paused: v.paused, stopped: v.stopped, person: v.person } : {}),
      // The whole screen is in an agent's hands: worth the person's eye.
      attention: !!v?.screen,
    };
    const key = JSON.stringify(activity);
    if (key !== this.lastActivity) {
      this.lastActivity = key;
      this.host.ui.emit("activity", activity);
    }
    if (!this.watching() || this.stateTimer) return;
    this.stateTimer = setTimeout(() => {
      this.stateTimer = undefined;
      if (!this.disposed) this.host.ui.emit("state", this.state());
    }, 100);
    this.pump();
  }

  onMessage(m: any): void {
    if (!m || typeof m !== "object" || this.disposed) return;
    const session = typeof m.session === "string" ? m.session : undefined;
    switch (m.type) {
      case "watch": {
        const id = typeof m.id === "string" ? m.id : "viewer";
        if (m.on === false) this.watchers.delete(id);
        else this.watchers.set(id, { until: this.engine.now() + WATCH_TTL_MS, ...(session ? { session } : {}) });
        this.host.ui.emit("state", this.state());
        this.pump();
        break;
      }
      // A page that just loaded asks what is going on now.
      case "activity":
        this.lastActivity = "";
        this.changed();
        break;
      case "pause":
        if (session) this.engine.pause(session, true);
        break;
      case "resume":
        if (session) this.engine.pause(session, false);
        break;
      case "stop":
        if (session) this.engine.stop(session);
        break;
      case "control":
        if (session) this.engine.control(session, m.on === true);
        break;
      case "input":
        if (session) this.inputs = this.inputs.then(() => this.input(session, m)).catch(() => {});
        break;
    }
  }

  /** The person's own click, drag, wheel, key or text from the live view: the same background way an agent acts. */
  private async input(sessionId: string, m: any): Promise<void> {
    const s = this.engine.sessions.get(sessionId);
    if (!s) return;
    try {
      if (!s.control) throw new ToolError("Take control first.");
      const size = s.frame;
      const px = (v: unknown, side: "width" | "height") => (typeof v === "number" && Number.isFinite(v) && size ? Math.round(Math.min(1, Math.max(0, v)) * size[side]) : undefined);
      const [x, y, toX, toY] = [px(m.x, "width"), px(m.y, "height"), px(m.toX, "width"), px(m.toY, "height")];
      const point = x !== undefined && y !== undefined;
      const act = (params: Record<string, unknown>) => this.engine.call(s.machine, "act", { app: s.app, ...params });
      const screen = (params: Record<string, unknown>) => this.engine.call(s.machine, "screen.act", params);
      switch (m.event) {
        case "click": {
          if (!point) return;
          const count = m.count === 2 || m.count === 3 ? m.count : 1;
          const right = m.button === "right";
          if (s.screen) await screen({ action: right ? "right_click" : count >= 2 ? "double_click" : "click", x, y });
          else await act({ kind: "click", x, y, ...(count > 1 ? { count } : {}), ...(right ? { button: "right" } : {}) });
          break;
        }
        case "drag":
          if (!point || toX === undefined || toY === undefined) return;
          if (s.screen) await screen({ action: "drag", x, y, toX, toY });
          else await act({ kind: "drag", x, y, toX, toY });
          break;
        case "wheel": {
          const dx = Math.max(-20, Math.min(20, Math.round(Number(m.dx) || 0)));
          const dy = Math.max(-20, Math.min(20, Math.round(Number(m.dy) || 0)));
          if (!dx && !dy) return;
          if (s.screen) await screen({ action: "scroll", ...(point ? { x, y } : {}), dx, dy });
          else await act({ kind: "scroll", ...(point ? { x, y } : {}), dx, dy });
          break;
        }
        case "key": {
          const keys = typeof m.keys === "string" ? m.keys.trim().toLowerCase().slice(0, 60) : "";
          if (!keys) return;
          if (s.screen) await screen({ action: "key", keys });
          else await act({ kind: "key", keys });
          break;
        }
        case "text": {
          const t = typeof m.text === "string" ? m.text.slice(0, 2000) : "";
          if (!t) return;
          if (s.screen) await screen({ action: "type", text: t.replace(/[\r\n]+/g, " ") });
          else await act({ kind: "type", text: t });
          break;
        }
      }
      s.lastUsed = this.engine.now();
    } catch (e) {
      this.host.ui.emit("error", { id: sessionId, text: this.engine.words(e, s).message });
    }
  }

  /** Pictures of each watched session's window, for as long as someone watches. */
  private pump(): void {
    for (const s of this.watched()) {
      if (this.pumps.has(s.id)) continue;
      this.pumps.add(s.id);
      void this.frames(s.id).finally(() => this.pumps.delete(s.id));
    }
  }

  private async frames(sessionId: string): Promise<void> {
    let since = 0;
    let failed = "";
    while (!this.disposed) {
      const s = this.engine.sessions.get(sessionId);
      if (!s || !this.watched().includes(s)) return;
      const started = this.engine.now();
      try {
        if (s.screen) {
          const p = await this.engine.call<ComputerPicture>(s.machine, "capture", { screen: true, maxSide: FRAME_SIDE }, undefined, 10_000);
          this.emitFrame(s, p, s.machineName);
          await this.engine.sleep(SCREEN_INTERVAL_MS);
        } else {
          const r = await this.engine.call<{ seq: number; picture?: ComputerPicture; title: string; cursor?: { x: number; y: number } }>(s.machine, "frame", { app: s.app, since, maxSide: FRAME_SIDE }, undefined, 10_000);
          since = r.seq;
          if (r.picture) this.emitFrame(s, r.picture, r.title, r.cursor);
        }
        failed = "";
      } catch (e) {
        // Said once (a minimized window, a locked Mac), then asked again more slowly.
        const text = this.engine.words(e, s).message;
        if (text !== failed) this.host.ui.emit("error", { id: s.id, text });
        failed = text;
        await this.engine.sleep(2_000);
      }
      const left = FRAME_INTERVAL_MS - (this.engine.now() - started);
      if (left > 0) await this.engine.sleep(left);
    }
  }

  private emitFrame(s: Session, p: ComputerPicture, title: string, cursor?: { x: number; y: number }): void {
    s.frame = { width: p.width, height: p.height };
    this.host.ui.emit("frame", { id: s.id, data: p.jpeg, width: p.width, height: p.height, title, ...(cursor ? { cursor } : {}) });
  }
}
