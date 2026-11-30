// A stand-in for the desktop app's computer-use socket (packages/desktop/src-tauri/src/computer/): the same lines of
// JSON-RPC, answered from maps a test fills. Tests of the node's link, core `Computers` and the `computer` plugin use it.
// With `version: 2` it also records: a demonstration (`teach.*`) that a test drives as the person would on the Mac
// (pressStart, show, speak, pressDone), and what the person did in an app an agent works in (`record.take`).

import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  ComputerActivity,
  ComputerApp,
  ComputerElement,
  ComputerKeyInfo,
  ComputerPicture,
  ComputerScreenAt,
  ComputerSpeech,
  ComputerStatus,
  ComputerStep,
  ComputerTeachPoll,
  ComputerTeachRecording,
  ComputerTeachState,
  ComputerTree,
} from "@piomio/shared";
import { createRpcPeer, ndjsonTransport } from "@piomio/shared";

export interface FakeApp {
  info: ComputerApp;
  tree: ComputerTree;
  text?: string;
}

export interface FakeComputer {
  sock: string;
  token: string;
  /** What the desktop app gives the process it supervises. */
  env: Record<string, string>;
  apps: Map<string, FakeApp>;
  /** Every `act`, `screen.act`, `panel.file`, `apps.open`, `settings.open` and `control.*` call, in order, with its method. */
  acts: Array<Record<string, unknown>>;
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

/** `version`: what the app says it can do; 2 adds `teach.*` and `record.take` (an app of version 1 knows no such method). */
export async function startFakeComputer(o: { dir?: string; apps?: FakeApp[]; frameWaitMs?: number; version?: 1 | 2 } = {}): Promise<FakeComputer> {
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

  const picture = (): ComputerPicture => ({ jpeg: JPEG, width: 800, height: 600, origin: { x: 0, y: 0 }, scale: 1 });
  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  const push = (event: ComputerActivity) => events.push({ seq: ++seq, event });

  const fake: FakeComputer = {
    sock,
    token,
    env: { PIOMIO_COMPUTER_SOCK: sock, PIOMIO_COMPUTER_TOKEN: token },
    apps: new Map((o.apps ?? []).map((a) => [a.info.id, a])),
    acts: [],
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
    if (a.info.closed) throw new Error(`closed: ${a.info.name} is closed to agents (${a.info.closed})`);
    if (change && a.info.readOnly) throw new Error(`read-only: agents only look at ${a.info.name}`);
    return a;
  };

  const handle = async (method: string, p: any): Promise<unknown> => {
    fake.calls.push(method);
    const failure = failing.get(method);
    if (failure) throw new Error(failure);
    if (fake.status.locked && method !== "status" && method !== "activity") throw new Error("locked: the Mac is locked");
    // An app from before teaching knows none of its methods.
    if (version < 2 && (method.startsWith("teach.") || method === "record.take")) throw new Error(`refused: no method ${method}`);
    switch (method) {
      case "status":
        return fake.status;
      case "settings.open":
        fake.acts.push({ method, ...p });
        return null;
      case "apps.list":
        return { apps: [...fake.apps.values()].map((a) => a.info).filter((a) => p?.installed || a.running) };
      case "apps.open": {
        const a = appOf(p, true);
        a.info.running = true;
        fake.acts.push({ method, ...p });
        return a.info;
      }
      case "tree":
        return appOf(p, false).tree;
      case "text": {
        const a = appOf(p, false);
        return { app: a.info.name, title: a.tree.window.title, text: a.text ?? "", truncated: false };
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
        fake.acts.push({ method, ...p });
        frameSeq++;
        return { how: p.ref ? "ax" : "event" };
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
        if (fake.teach.state !== "off") throw new Error("refused: a demonstration is already going on");
        const a = appOf(p, true);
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
