// A stand-in for the desktop app's computer-use socket (packages/desktop/src-tauri/src/computer/): the same lines of
// JSON-RPC, answered from maps a test fills. Tests of the node's link, core `Computers` and the `computer` plugin use it.
// With `version: 2` it also records: a demonstration (`teach.*`) that a test drives as the person would on the Mac
// (pressStart, show, speak, pressDone), and what the person did in an app an agent works in (`record.take`).
// With `version: 3` it also has the switches for the closed kinds of apps (`limits.*`), typing from the vault
// (`secret.type`, kept in `secrets` for assertions only, never in `acts`), and an agent's request for the person's
// hands (`ask.*`, driven with `ask.pressDone()`, `ask.pressCannot()`, `ask.personDid(steps)`).

import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  ComputerActivity,
  ComputerApp,
  ComputerAskPoll,
  ComputerAskResult,
  ComputerAskState,
  ComputerElement,
  ComputerKeyInfo,
  ComputerOpen,
  ComputerPicture,
  ComputerScreenAt,
  ComputerSecretField,
  ComputerSpeech,
  ComputerStatus,
  ComputerStep,
  ComputerTeachPoll,
  ComputerTeachRecording,
  ComputerTeachState,
  ComputerTree,
} from "@piomio/shared";
import { COMPUTER_OPEN, createRpcPeer, ndjsonTransport } from "@piomio/shared";

/**
 * `info` is the app as it stands with every switch off: an app with a `kind` whose kind the person opened
 * (`limits.set`) is listed and guarded without its `closed` / `readOnly`.
 */
export interface FakeApp {
  info: ComputerApp;
  tree: ComputerTree;
  text?: string;
  /** What `text` says is in the field that has the keyboard. */
  focused?: string;
}

/** A value `secret.type` typed, and where: for a test's assertions only (the app itself keeps none). */
export interface FakeSecret {
  app: string;
  ref?: string;
  field: ComputerSecretField;
  text: string;
  screen?: true;
}

export interface FakeComputer {
  sock: string;
  token: string;
  /** What the desktop app gives the process it supervises. */
  env: Record<string, string>;
  apps: Map<string, FakeApp>;
  /**
   * Every `act`, `screen.act`, `panel.file`, `apps.open`, `settings.open`, `control.*` and `limits.set` call, in
   * order, with its method; a `secret.type` too, without its text.
   */
  acts: Array<Record<string, unknown>>;
  /** What `secret.type` typed (version 3). */
  secrets: FakeSecret[];
  /** The kinds of apps the person opened on this Mac (version 3: `limits.*`). */
  open: Set<ComputerOpen>;
  /** The app in front (its bundle id): what `secret.type {screen: true}` requires to be the app it names. */
  front?: string;
  /** The field that has the keyboard anywhere on the Mac is a password field (or secure input is on): `screen.act` types nothing. */
  secureFocus: boolean;
  /**
   * An agent's request for the person's hands (version 3): where the bar stands and what `ask.begin` asked. A test
   * presses its buttons and does steps in the named app as the person would.
   */
  ask: {
    state: ComputerAskState;
    begun?: { what: string; who?: string; app?: string };
    pressDone(): void;
    pressCannot(): void;
    /** The person did these steps in the named app while the bar is up (kept as the Mac keeps them: the contract's filter). */
    personDid(steps: ComputerStep[]): void;
  };
  /** Every call's method, in order. */
  calls: string[];
  status: ComputerStatus;
  /** What `key.info` answers for these keys (default: a text area, no menu item, no default button). */
  keys: Map<string, ComputerKeyInfo>;
  /** What `screen.at` answers (default: nothing readable there). */
  screenAt: ComputerScreenAt;
  /** The person's answer to the whole-screen confirmation. */
  allowControl: boolean;
  /** The person used this app just now: `act` there answers `person` for `ms` (default 3000) and an activity says so. */
  personIn(app: string, ms?: number): void;
  /** Whole-screen control ended on the Mac. */
  endControl(why: "esc" | "timeout" | "ended"): void;
  /** A method answers this error until `fail(method)` clears it. */
  fail(method: string, error?: string): void;
  /** How many connections said hello. */
  hellos: number;
  /**
   * The demonstration on this Mac (version 2): where the bar stands, what `teach.begin` asked for, and every
   * `teach.say` the hub sent.
   */
  teach: { state: ComputerTeachState; begun?: { app: string; goal: string; who?: string; speech: boolean }; said: Array<{ text: string; at: number }> };
  /** The person presses Start on the bar: recording begins with the app and its window. */
  pressStart(): void;
  /** The person does these steps in the app (pressing Start first when they have not); `images`: pictures of framed places, by the names the steps use. */
  show(steps: ComputerStep[], images?: Record<string, string>): void;
  /** The person presses Done on the bar. */
  pressDone(): void;
  /** The person presses Cancel on the bar. */
  pressCancel(): void;
  /** The person says something while showing: a piece of speech for the next `teach.poll`. */
  speak(piece?: Partial<ComputerSpeech>): ComputerSpeech;
  /** The person did these steps in an app an agent works in: the next `record.take` for it hands them out. */
  personDid(app: string, steps: ComputerStep[]): void;
  /** Stops listening and drops its connections; `restart()` listens again on the same path. */
  stop(): Promise<void>;
  restart(): Promise<void>;
  close(): Promise<void>;
}

/** The smallest JPEG there is (1×1, grey). */
const JPEG =
  "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/yQALCAABAAEBAREA/8wABgAQEAX/2gAIAQEAAD8A0s8g/9k=";

export function fakeApp(id: string, name: string, elements: Array<Partial<ComputerElement> & { role: string; name: string }> = [], o: Partial<ComputerApp> = {}): FakeApp {
  const window = { id: 1, title: "Untitled", minimized: false };
  return {
    info: { id, name, running: true, windows: [window], ...o },
    tree: {
      app: id,
      window: { ...window, bounds: { x: 0, y: 0, width: 800, height: 600 } },
      gen: 1,
      elements: elements.map((e, i) => ({ ref: `e${i + 1}`, enabled: true, ...e })),
      truncated: false,
    },
  };
}

/** The Mac's refusals for a key that sends the line and for text with a control character (guard.rs). */
const KEY_SENDS = "refused: Return, and the keys read as Return (Ctrl+M, Ctrl+J, Ctrl+O), send the line here: that is computer_send's, on the person's card";
const TEXT_CONTROL = "refused: the text has a line break or a control character, which an app of this kind may read as Return: type one line, and send it with computer_send";

function sendsLine(keys: string): boolean {
  const parts = keys.trim().toLowerCase().split("+").map((k) => k.trim());
  const key = parts.pop();
  return key === "enter" || key === "return" || ((key === "m" || key === "j" || key === "o") && parts.some((m) => m === "ctrl" || m === "control"));
}

/** The line Return would send from a field (guard.rs's line_to_send): all of it, or a terminal's last line. */
function lineToSend(value: string | undefined, terminal: boolean): string | undefined {
  const v = String(value ?? "").replace(/\r\n?/g, "\n");
  if (!terminal) return v.trim() || undefined;
  return v.split("\n").map((l) => l.trim()).filter(Boolean).pop();
}

/** The roles `secret.type` types a username or a one-time code into. */
const TEXT_ROLES = new Set(["text field", "text area", "search field", "combo box"]);
/** Where a username or a one-time code may be typed (a search field or a text area keeps or shows too much). */
const SECRET_ROLES = new Set(["text field", "combo box"]);
/** What is kept of the person's steps in an app of a ComputerOpen kind: never what they typed. */
const KIND_STEPS = new Set(["app", "window", "click", "menu", "file"]);

/**
 * `version`: what the app says it can do; 2 adds `teach.*` and `record.take`, 3 `limits.*`, `secret.type` and
 * `ask.*` (an older app knows no such method).
 */
export async function startFakeComputer(o: { dir?: string; apps?: FakeApp[]; frameWaitMs?: number; version?: 1 | 2 | 3 } = {}): Promise<FakeComputer> {
  const dir = o.dir ?? mkdtempSync(join(tmpdir(), "pc-"));
  const sock = join(dir, "s");
  const token = randomBytes(16).toString("hex");
  const wait = o.frameWaitMs ?? 30;
  const version = o.version ?? 1;
  const failing = new Map<string, string>();
  const person = new Map<string, number>();
  const events: Array<{ seq: number; event: ComputerActivity }> = [];
  const sockets = new Set<Socket>();
  let seq = 1;
  let frameSeq = 1;
  let server: Server | undefined;
  /** The demonstration being shown or waiting to be taken. */
  let lesson: { id: string; app: FakeApp; startedAt: number; endedAt: number; steps: ComputerStep[]; images: Record<string, string>; speech: ComputerSpeech[] } | undefined;
  let lessons = 0;
  let teachSeq = 1;
  let speechId = 0;
  const recorded = new Map<string, ComputerStep[]>();
  /** The request being answered or waiting to be taken. */
  let asked: { id: string; app?: FakeApp; named?: string; askedAt: number; endedAt: number; steps: ComputerStep[] } | undefined;
  let asks = 0;
  let askSeq = 1;

  const picture = (): ComputerPicture => ({ jpeg: JPEG, width: 800, height: 600, origin: { x: 0, y: 0 }, scale: 1 });
  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  const push = (event: ComputerActivity) => events.push({ seq: ++seq, event });

  const fake: FakeComputer = {
    sock,
    token,
    env: { PIOMIO_COMPUTER_SOCK: sock, PIOMIO_COMPUTER_TOKEN: token },
    apps: new Map((o.apps ?? []).map((a) => [a.info.id, a])),
    acts: [],
    secrets: [],
    open: new Set(),
    secureFocus: false,
    ask: {
      state: "off",
      pressDone: () => answer("done"),
      pressCannot: () => answer("cannot"),
      personDid(steps) {
        if (!asked || fake.ask.state !== "waiting") throw new Error("the bar is not up");
        // Nothing is kept when no app was named or the app is closed to agents; in an app of the five kinds, never typing.
        if (!asked.app || infoOf(asked.app).closed) return;
        asked.steps.push(...(asked.app.info.kind ? steps.filter((s) => KIND_STEPS.has(s.kind)) : steps));
        askSeq++;
      },
    },
    calls: [],
    status: { version, permissions: { screen: true, accessibility: true }, locked: false, control: false },
    keys: new Map(),
    screenAt: {},
    allowControl: true,
    hellos: 0,
    teach: { state: "off", said: [] },
    pressStart() {
      if (!lesson || fake.teach.state !== "ask") throw new Error("the bar does not wait for Start");
      const at = Date.now();
      lesson.startedAt = at;
      lesson.steps.push(
        { kind: "app", at, app: lesson.app.info.id, name: lesson.app.info.name, ...(lesson.app.info.version ? { version: lesson.app.info.version } : {}) },
        { kind: "window", at, title: lesson.app.tree.window.title },
      );
      teachTo("on");
    },
    show(steps, images = {}) {
      if (fake.teach.state === "ask") fake.pressStart();
      if (!lesson || fake.teach.state !== "on") throw new Error("nothing is being recorded");
      lesson.steps.push(...steps);
      Object.assign(lesson.images, images);
      teachSeq++;
    },
    pressDone() {
      if (!lesson || fake.teach.state !== "on") throw new Error("the bar shows no Done");
      lesson.endedAt = Date.now();
      teachTo("done");
    },
    pressCancel() {
      if (fake.teach.state !== "ask" && fake.teach.state !== "on") throw new Error("the bar is not up");
      lesson = undefined;
      teachTo("cancelled");
    },
    speak(piece = {}) {
      if (!lesson || fake.teach.state !== "on") throw new Error("nothing is being recorded");
      const speech: ComputerSpeech = { id: ++speechId, data: Buffer.from("speech").toString("base64"), mimeType: "audio/webm", durationMs: 1500, at: Date.now(), ...piece };
      lesson.speech.push(speech);
      teachSeq++;
      return speech;
    },
    personDid(app, steps) {
      recorded.set(app, [...(recorded.get(app) ?? []), ...steps]);
    },
    personIn(app, ms = 3000) {
      person.set(app, Date.now() + ms);
      push({ type: "person", app, at: Date.now() });
    },
    endControl(why) {
      fake.status.control = false;
      push({ type: "control-ended", why });
    },
    fail(method, error) {
      if (error === undefined) failing.delete(method);
      else failing.set(method, error);
    },
    stop: () =>
      new Promise((resolve) => {
        for (const s of sockets) s.destroy();
        sockets.clear();
        if (!server) return resolve();
        server.close(() => resolve());
        server = undefined;
      }),
    restart: async () => {
      await fake.stop();
      rmSync(sock, { force: true });
      await listen();
    },
    close: async () => {
      await fake.stop();
      if (!o.dir) rmSync(dir, { recursive: true, force: true });
    },
  };

  /** The app as agents meet it now: an open kind's apps are neither closed nor look-only. */
  const infoOf = (a: FakeApp): ComputerApp => {
    if (!a.info.kind || !fake.open.has(a.info.kind)) return a.info;
    const { closed: _closed, readOnly: _readOnly, ...rest } = a.info;
    return rest;
  };
  const opened = (): ComputerOpen[] => COMPUTER_OPEN.filter((k) => fake.open.has(k));
  const askTo = (state: ComputerAskState) => {
    fake.ask.state = state;
    askSeq++;
  };
  const answer = (how: "done" | "cannot") => {
    if (!asked || fake.ask.state !== "waiting") throw new Error("the bar is not up");
    asked.endedAt = Date.now();
    askTo(how);
  };
  const teachTo = (state: ComputerTeachState) => {
    fake.teach.state = state;
    teachSeq++;
  };
  /** What the bar counts: every step but where the person was and what they said. */
  const actions = () => lesson?.steps.filter((s) => s.kind !== "app" && s.kind !== "window" && s.kind !== "say").length ?? 0;

  /** The app a call names: refused when it is closed, not there, or (for a change) read-only. */
  const appOf = (p: any, change: boolean): FakeApp => {
    const a = fake.apps.get(String(p?.app ?? ""));
    if (!a) throw new Error(`not-running: no app ${p?.app}`);
    const info = infoOf(a);
    if (info.closed) throw new Error(`closed: ${a.info.name} is closed to agents (${info.closed})`);
    if (change && info.readOnly) throw new Error(`read-only: agents only look at ${a.info.name}`);
    return a;
  };
  /** Would this key type one character (alone or with shift)? */
  const printable = (keys: unknown): boolean => {
    const parts = String(keys ?? "").toLowerCase().split("+").map((k) => k.trim());
    const key = parts.pop() ?? "";
    return [...key].length === 1 && parts.every((m) => m === "shift");
  };

  const handle = async (method: string, p: any): Promise<unknown> => {
    fake.calls.push(method);
    const failure = failing.get(method);
    if (failure) throw new Error(failure);
    if (fake.status.locked && method !== "status" && method !== "activity") throw new Error("locked: the Mac is locked");
    // An app from before teaching knows none of its methods.
    if (version < 2 && (method.startsWith("teach.") || method === "record.take")) throw new Error(`refused: no method ${method}`);
    if (version < 3 && (method.startsWith("ask.") || method.startsWith("limits.") || method === "secret.type")) throw new Error(`refused: no method ${method}`);
    switch (method) {
      case "status":
        return fake.status;
      case "settings.open":
        fake.acts.push({ method, ...p });
        return null;
      case "apps.list":
        return { apps: [...fake.apps.values()].map(infoOf).filter((a) => p?.installed || a.running) };
      case "apps.open": {
        const a = appOf(p, true);
        a.info.running = true;
        fake.acts.push({ method, ...p });
        return infoOf(a);
      }
      case "tree":
        return appOf(p, false).tree;
      case "text": {
        const a = appOf(p, false);
        return { app: a.info.name, title: a.tree.window.title, ...(a.focused !== undefined ? { focused: a.focused } : {}), text: a.text ?? "", truncated: false };
      }
      case "capture":
        if (!p?.screen) appOf(p, false);
        return picture();
      case "frame": {
        const a = appOf(p, false);
        if ((p?.since ?? 0) >= frameSeq) await sleep(wait);
        return { seq: frameSeq, ...((p?.since ?? 0) < frameSeq ? { picture: picture() } : {}), title: a.tree.window.title };
      }
      case "at": {
        const a = appOf(p, false);
        const hit = a.tree.elements.find((e) => e.bounds && p.x >= e.bounds.x && p.x < e.bounds.x + e.bounds.width && p.y >= e.bounds.y && p.y < e.bounds.y + e.bounds.height);
        return hit ?? null;
      }
      case "act": {
        const a = appOf(p, true);
        if ((person.get(a.info.id) ?? 0) > Date.now()) throw new Error(`person: the person is using ${a.info.name}`);
        if (p.ref && !a.tree.elements.some((e) => e.ref === p.ref)) throw new Error(`gone: no control ${p.ref}`);
        // In an app of the five kinds an agent's Return is `send`'s; the person's own hand (the live view) is not held to it.
        if (a.info.kind && !p.person && p.kind === "key" && sendsLine(String(p.keys))) throw new Error(KEY_SENDS);
        if (a.info.kind && !p.person && p.kind === "type" && /[\u0000-\u0008\u000a-\u001f\u007f]/.test(String(p.text ?? ""))) throw new Error(TEXT_CONTROL);
        fake.acts.push({ method, ...p });
        frameSeq++;
        return { how: p.ref ? "ax" : "event" };
      }
      case "send": {
        if (version < 3) throw new Error("refused: no method send");
        const a = appOf(p, true);
        if (!a.info.kind) throw new Error(`refused: ${a.info.name} is no app where Return is sent this way`);
        if ((person.get(a.info.id) ?? 0) > Date.now()) throw new Error(`person: the person is using ${a.info.name}`);
        const text = String(p.text ?? "");
        if (!text.trim() || text !== text.trim()) throw new Error("refused: send takes the line as the field holds it, with no space around it");
        const held = lineToSend(a.focused, a.info.kind === "terminals");
        if (held !== text) return { sent: false, ...(held !== undefined ? { held: held.slice(0, 500) } : {}) };
        fake.acts.push({ method, app: p.app, text });
        frameSeq++;
        return { sent: true };
      }
      case "key.info":
        appOf(p, false);
        return fake.keys.get(String(p.keys)) ?? { focus: { role: "AXTextArea", search: false, panel: false, text: true } };
      case "panel.file":
        appOf(p, true);
        fake.acts.push({ method, ...p });
        return null;
      case "control.begin":
        fake.acts.push({ method, ...p });
        fake.status.control = fake.allowControl;
        return { ok: fake.allowControl };
      case "control.end":
        fake.acts.push({ method });
        if (fake.status.control) fake.endControl("ended");
        return null;
      case "screen.act":
        if (!fake.status.control) throw new Error("control-off: whole-screen control is off");
        if (fake.secureFocus && (p?.action === "type" || (p?.action === "key" && printable(p?.keys)))) throw new Error("refused: a password field is the person's to fill");
        fake.acts.push({ method, ...p });
        frameSeq++;
        return null;
      case "screen.at":
        return fake.screenAt;
      case "activity": {
        const since = Number(p?.since ?? 0);
        if (!events.some((e) => e.seq > since)) await sleep(wait);
        return { seq, events: events.filter((e) => e.seq > since).map((e) => e.event) };
      }
      case "teach.begin": {
        if (fake.teach.state !== "off") throw new Error("refused: busy: a demonstration is going on on this Mac");
        if (fake.ask.state === "waiting") throw new Error("refused: busy: a request waits for the person on this Mac");
        const a = appOf(p, true);
        // Opened by the person or not: what they type in a terminal or an editor may be a password.
        if (a.info.kind && fake.status.version >= 3) throw new Error(`refused: a demonstration is not recorded in ${a.info.name} (${a.info.kind})`);
        if (!a.info.running) throw new Error(`not-running: ${a.info.name} is not running`);
        if (!fake.status.permissions.accessibility) throw new Error("permission:accessibility: Piomio may not use this Mac's apps");
        lesson = { id: `lesson-${++lessons}`, app: a, startedAt: Date.now(), endedAt: 0, steps: [], images: {}, speech: [] };
        fake.teach.begun = { app: a.info.id, goal: String(p?.goal ?? ""), ...(typeof p?.who === "string" ? { who: p.who } : {}), speech: p?.speech === true };
        fake.teach.said = [];
        teachTo("ask");
        return { id: lesson.id };
      }
      case "teach.poll": {
        const since = Number(p?.since ?? 0);
        if (since >= teachSeq) await sleep(wait);
        const speech = lesson?.speech.splice(0) ?? [];
        const poll: ComputerTeachPoll = { seq: teachSeq, state: fake.teach.state, steps: actions(), ...(speech.length ? { speech } : {}) };
        // A cancelled demonstration is said once, then there is none.
        if (fake.teach.state === "cancelled") fake.teach.state = "off";
        return poll;
      }
      case "teach.say": {
        if (!lesson || (fake.teach.state !== "on" && fake.teach.state !== "done")) throw new Error("refused: no demonstration is going on");
        const said = { text: String(p?.text ?? ""), at: Number(p?.at ?? Date.now()) };
        fake.teach.said.push(said);
        // Where it was said, among the steps that came after it.
        let i = lesson.steps.length;
        while (i > 0 && lesson.steps[i - 1].at > said.at) i--;
        lesson.steps.splice(i, 0, { kind: "say", ...said });
        teachSeq++;
        return null;
      }
      case "teach.end":
        if (fake.teach.state !== "ask" && fake.teach.state !== "on") throw new Error("refused: no demonstration is going on");
        // Done before Start has nothing to hand over.
        if (p?.how === "done" && fake.teach.state === "on") fake.pressDone();
        else fake.pressCancel();
        return null;
      case "teach.take": {
        if (!lesson || fake.teach.state !== "done") throw new Error("refused: nothing to take");
        const { id, app, startedAt, endedAt, steps, images } = lesson;
        const taken: ComputerTeachRecording = { id, app: { id: app.info.id, name: app.info.name, ...(app.info.version ? { version: app.info.version } : {}) }, startedAt, endedAt, steps, images };
        lesson = undefined;
        teachTo("off");
        return taken;
      }
      case "record.take": {
        const app = String(p?.app ?? "");
        const steps = recorded.get(app) ?? [];
        recorded.delete(app);
        return { steps };
      }
      case "limits.get":
        return { open: opened() };
      case "limits.set": {
        const open: unknown[] = Array.isArray(p?.open) ? p.open : [];
        const unknown = open.find((k) => !(COMPUTER_OPEN as readonly unknown[]).includes(k));
        if (unknown !== undefined) throw new Error(`refused: no kind of app ${String(unknown)}`);
        fake.open = new Set(open as ComputerOpen[]);
        fake.acts.push({ method, open: opened() });
        return { open: opened() };
      }
      case "secret.type": {
        const a = appOf(p, true);
        // Open or not: a browser, an editor, a terminal may show or keep what is typed.
        if (a.info.kind) throw new Error(`refused: secrets are not typed into ${a.info.name} (${a.info.kind})`);
        const field = p?.field as ComputerSecretField;
        if (field !== "password" && field !== "username" && field !== "totp") throw new Error("refused: field must be password, username or totp");
        if (typeof p?.text !== "string" || !p.text) throw new Error("refused: nothing to type");
        if (p.text.length > 1024) throw new Error("refused: a secret longer than 1024 characters is not typed");
        if (p?.screen === true) {
          if (!fake.status.control) throw new Error("control-off: whole-screen control is off");
          if (fake.front !== a.info.id) throw new Error(`refused: ${a.info.name} is not in front`);
        }
        if ((person.get(a.info.id) ?? 0) > Date.now()) throw new Error(`person: the person is using ${a.info.name}`);
        const target = p?.ref ? a.tree.elements.find((e) => e.ref === p.ref) : a.tree.elements.find((e) => e.focused);
        if (p?.ref && !target) throw new Error(`gone: no control ${p.ref}`);
        if (!target) throw new Error("refused: no field has the keyboard");
        if (field === "password" && !target.secure) throw new Error("refused: a password is typed only into a password field");
        if (field !== "password" && (target.secure || !SECRET_ROLES.has(target.role))) throw new Error(`refused: a ${field === "totp" ? "one-time code" : "username"} is typed only into a text field that is no password field`);
        // A plain field shows what it holds; a secure one never has a value.
        if (!target.secure) target.value = p.text;
        fake.secrets.push({ app: a.info.id, ...(p?.ref ? { ref: String(p.ref) } : {}), field, text: p.text, ...(p?.screen === true ? { screen: true as const } : {}) });
        fake.acts.push({ method, app: a.info.id, ...(p?.ref ? { ref: p.ref } : {}), field, ...(p?.screen === true ? { screen: true } : {}) });
        frameSeq++;
        return {};
      }
      case "ask.begin": {
        if (fake.ask.state === "waiting") throw new Error("refused: busy: another request waits for the person on this Mac");
        if (fake.teach.state === "ask" || fake.teach.state === "on") throw new Error("refused: busy: a demonstration is going on on this Mac");
        if (typeof p?.what !== "string" || !p.what.trim()) throw new Error("refused: what is required");
        // The app may be closed to agents, not on this Mac (its name is then its id), or not named at all: the bar only says where.
        const a = typeof p?.app === "string" ? fake.apps.get(p.app) : undefined;
        asked = { id: `ask-${++asks}`, ...(a ? { app: a } : {}), ...(typeof p?.app === "string" ? { named: p.app } : {}), askedAt: Date.now(), endedAt: 0, steps: [] };
        fake.ask.begun = { what: p.what, ...(typeof p?.who === "string" ? { who: p.who } : {}), ...(typeof p?.app === "string" ? { app: p.app } : {}) };
        askTo("waiting");
        return { id: asked.id };
      }
      case "ask.poll": {
        const since = Number(p?.since ?? 0);
        if (since >= askSeq) await sleep(wait);
        const poll: ComputerAskPoll = { seq: askSeq, state: fake.ask.state, steps: asked?.steps.filter((s) => s.kind !== "app" && s.kind !== "window").length ?? 0 };
        return poll;
      }
      case "ask.end":
        if (asked && fake.ask.state === "waiting" && (p?.how === "done" || p?.how === "cannot")) answer(p.how);
        else if (asked && p?.how === "cancel") {
          // Taken down: its steps are dropped, also those of an answer nobody took.
          asked = undefined;
          askTo("off");
        }
        return {};
      case "ask.take": {
        if (asked && fake.ask.state === "waiting") throw new Error("refused: nothing to take: the person has not answered");
        if (!asked || (fake.ask.state !== "done" && fake.ask.state !== "cannot")) throw new Error("refused: nothing to take");
        const where = asked.app ? { id: asked.app.info.id, name: asked.app.info.name } : asked.named ? { id: asked.named, name: asked.named } : undefined;
        const taken: ComputerAskResult = { id: asked.id, state: fake.ask.state, ...(where ? { app: where } : {}), askedAt: asked.askedAt, endedAt: asked.endedAt, steps: asked.steps.slice(0, 400) };
        asked = undefined;
        askTo("off");
        return taken;
      }
      default:
        throw new Error(`refused: no method ${method}`);
    }
  };

  const listen = () =>
    new Promise<void>((resolve, reject) => {
      const s = createServer((socket) => {
        sockets.add(socket);
        socket.on("close", () => sockets.delete(socket));
        socket.on("error", () => {});
        const peer = createRpcPeer(ndjsonTransport(socket, socket));
        let said = false;
        peer.handleAny((method, p) => {
          if (!said) {
            if (method !== "hello" || p?.token !== token) {
              // After the answer leaves: the caller sees why, then the line drops.
              setTimeout(() => socket.destroy(), 5);
              throw new Error("refused: say hello with the token first");
            }
            said = true;
            fake.hellos++;
            return { version, platform: "darwin" };
          }
          return handle(method, p);
        });
      });
      s.once("error", reject);
      s.listen(sock, () => {
        server = s;
        resolve();
      });
    });

  await listen();
  return fake;
}
