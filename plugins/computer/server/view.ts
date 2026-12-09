// The live view's backend: who works where and what they do now, the app's window as pictures while someone watches,
// and the person's switches — pause, stop, taking the app over from wherever they are, and showing the agent a task
// (Teach; the showing itself happens on the Mac). What they do while in control is noted as steps: the agent's next
// result tells it (teaching.ts). An agent's request for the person's hands on a Mac (asking.ts) shows here too.

import type { ComputerElement, ComputerPicture, ComputerScreenAt, ComputerTarget } from "@piomio/shared";
import { COMPUTER_TEACH_VERSION } from "@piomio/shared";
import type { Asking, AskView } from "./asking.ts";
import { Engine, ToolError, type Host, type Session } from "./engine.ts";
import type { Teaching, TeachView } from "./teaching.ts";

/** A viewer says it is watching every 20 s; it counts for this long. */
export const WATCH_TTL_MS = 30_000;
/** At most one picture this often. */
const FRAME_INTERVAL_MS = 200;
const FRAME_SIDE = 1280;
/** The screen has no "changed" signal: looked at this often while it is handed over. */
const SCREEN_INTERVAL_MS = 500;
/** How long the person's click waits for "what is under the pointer" before it goes to the app anyway. */
const INSPECT_MS = 300;
/** The roles typing goes into. */
const FIELDS = new Set(["text field", "text area", "search field", "combo box", "password field"]);
/** Typing from the live view with no click that said where: the field may hold a password, so no value is noted. */
const SOME_FIELD: ComputerTarget = { role: "the field that has the keyboard", name: "" };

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
  /** The person can show a task in this app (the Mac's app records, and agents may act here). */
  canTeach: boolean;
  /** The agent asked the person to do something in this app and waits for them. */
  asking: boolean;
}

/** What a viewer is sent: the sessions, the one shown by default, the demonstrations going on and the requests to the person. */
export interface ViewState {
  sessions: SessionView[];
  current?: string;
  teach: TeachView[];
  asks: AskView[];
}

export class View {
  private engine: Engine;
  private host: Host;
  private teaching: Teaching;
  private asking: Asking;
  /** The field the person's typing from the live view goes to, when their last click there said so. */
  private fields = new WeakMap<Session, ComputerTarget>();
  private watchers = new Map<string, Watcher>();
  private pumps = new Set<string>();
  private stateTimer: ReturnType<typeof setTimeout> | undefined;
  private lastActivity = "";
  private inputs: Promise<void> = Promise.resolve();
  private disposed = false;

  constructor(engine: Engine, host: Host, teaching: Teaching, asking: Asking) {
    this.engine = engine;
    this.host = host;
    this.teaching = teaching;
    this.asking = asking;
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
      // Never in an app of a kind the person opened by a switch: what is typed there may be a password.
      canTeach: !s.readOnly && !s.kind && s.version >= COMPUTER_TEACH_VERSION,
      asking: this.engine.waits(s),
    };
  }

  state(): ViewState {
    const cur = this.current();
    return { sessions: [...this.engine.sessions.values()].map((s) => this.view(s)), ...(cur ? { current: cur.id } : {}), teach: this.teaching.state(), asks: this.asking.state() };
  }

  /** Something changed: the title bar hears at once (when it differs), viewers a moment later. */
  private changed(): void {
    if (this.disposed) return;
    const cur = this.current();
    const v = cur ? this.view(cur) : undefined;
    const asks = this.asking.state();
    const activity = {
      running: !!v,
      ...(v ? { busy: v.busy, agentId: v.agentId, app: v.appName, machine: v.machineName, control: v.control, paused: v.paused, stopped: v.stopped, person: v.person, screen: v.screen } : {}),
      // An agent waits for the person's hands on a Mac.
      ...(asks.length ? { ask: { agent: asks[0].agentName, machine: asks[0].machineName } } : {}),
      // The whole screen is in an agent's hands, or an agent asks for the person's: worth their eye.
      attention: !!v?.screen || asks.length > 0,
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
      case "teach": {
        // Teach in the view's menu, for the app of the session shown (the lesson is for the agent whose chat the view
        // says is open, when it can work on a computer); Done and Cancel on the view's line, as the bar's own.
        const s = session ? this.engine.sessions.get(session) : undefined;
        if (m.on === true && s) void this.teaching.startByPerson(s, m.chatAgent).catch((e) => this.teachFailed(e, s));
        else if (m.on === false && typeof m.machine === "string" && (m.how === "done" || m.how === "cancel")) void this.teaching.finish(m.machine, m.how).catch((e) => this.teachFailed(e));
        break;
      }
    }
  }

  /** Why a demonstration did not start or end, for the view to say in the person's language (`code`), with the words as they are. */
  private teachFailed(e: unknown, s?: Session): void {
    const err = this.engine.words(e, s ?? { machineName: "the Mac", appName: "the app" });
    this.host.ui.emit("error", { id: s?.id ?? "", text: err.message, code: `teach.${err.code ?? "failed"}`, ...(s ? { machine: s.machineName, app: s.appName } : {}) });
  }

  /** The control under a point of the picture, when the app can say before the person's input goes to it. */
  private under(s: Session, x: number, y: number): Promise<ComputerElement | undefined> {
    const ask = s.screen
      ? this.engine.call<ComputerScreenAt>(s.machine, "screen.at", { x, y }).then((at) => at?.element)
      : this.engine.call<ComputerElement | null>(s.machine, "at", { app: s.app, x, y }).then((e) => e ?? undefined);
    return Promise.race([ask.catch(() => undefined), this.engine.sleep(INSPECT_MS).then(() => undefined)]);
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
      // person: their own hand. The Mac holds an agent's keys in a terminal or a browser to rules that are not theirs.
      const act = (params: Record<string, unknown>) => this.engine.call(s.machine, "act", { app: s.app, person: true, ...params });
      const screen = (params: Record<string, unknown>) => this.engine.call(s.machine, "screen.act", { person: true, ...params });
      // What they do in the app is a step for the agent's next result. Not with the whole screen: that is every app's.
      const note = s.screen ? undefined : this.teaching;
      // In an app of a kind the person opened by a switch, only where they clicked is kept, as the Mac's own recording
      // does there (Keeps::Clicks): a password typed into a terminal is plain typing.
      const typed = s.kind ? undefined : note;
      const at = this.engine.now();
      const target = (e: ComputerElement | undefined): ComputerTarget | undefined => (e ? { role: e.role, name: e.name, ...(e.secure ? { secure: true as const } : {}) } : undefined);
      switch (m.event) {
        case "click": {
          if (!point) return;
          const count = m.count === 2 || m.count === 3 ? m.count : 1;
          const right = m.button === "right";
          // Asked before the click: it may change what is there.
          const on = note ? target(await this.under(s, x, y)) : undefined;
          if (s.screen) await screen({ action: right ? "right_click" : count >= 2 ? "double_click" : "click", x, y });
          else await act({ kind: "click", x, y, ...(count > 1 ? { count } : {}), ...(right ? { button: "right" } : {}) });
          note?.took(s, { kind: "click", at, target: on ?? { role: "a spot of the window with no control", name: `${x}, ${y}` }, count, ...(right ? { button: "right" as const } : {}) });
          if (right) break;
          if (on && FIELDS.has(on.role)) this.fields.set(s, on);
          else this.fields.delete(s);
          break;
        }
        case "drag": {
          if (!point || toX === undefined || toY === undefined) return;
          const [from, to] = note ? await Promise.all([this.under(s, x, y), this.under(s, toX, toY)]) : [];
          if (s.screen) await screen({ action: "drag", x, y, toX, toY });
          else await act({ kind: "drag", x, y, toX, toY });
          const [a, b] = [target(from), target(to)];
          typed?.took(s, { kind: "drag", at, ...(a ? { from: a } : {}), ...(b ? { to: b } : {}) });
          this.fields.delete(s);
          break;
        }
        case "wheel": {
          const dx = Math.max(-20, Math.min(20, Math.round(Number(m.dx) || 0)));
          const dy = Math.max(-20, Math.min(20, Math.round(Number(m.dy) || 0)));
          if (!dx && !dy) return;
          if (s.screen) await screen({ action: "scroll", ...(point ? { x, y } : {}), dx, dy });
          else await act({ kind: "scroll", ...(point ? { x, y } : {}), dx, dy });
          typed?.took(s, { kind: "scroll", at, count: 1 });
          break;
        }
        case "key": {
          const keys = typeof m.keys === "string" ? m.keys.trim().toLowerCase().slice(0, 60) : "";
          if (!keys) return;
          if (s.screen) await screen({ action: "key", keys });
          else await act({ kind: "key", keys });
          typed?.took(s, { kind: "key", at, keys, count: 1 });
          // The keyboard may have moved to another field.
          if (/(?:^|\+)(?:tab|enter|return|esc|escape)$/.test(keys)) this.fields.delete(s);
          break;
        }
        case "text": {
          const t = typeof m.text === "string" ? m.text.slice(0, 2000) : "";
          if (!t) return;
          if (s.screen) await screen({ action: "type", text: t.replace(/[\r\n]+/g, " ") });
          else await act({ kind: "type", text: t });
          // A value only where the click said which field it is, and never a password field's.
          const field = this.fields.get(s);
          typed?.took(s, field ? (field.secure ? { kind: "type", at, target: field, secret: true } : { kind: "type", at, target: field, value: t }) : { kind: "type", at, target: SOME_FIELD });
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
