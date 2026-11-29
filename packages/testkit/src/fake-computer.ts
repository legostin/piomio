// A stand-in for the desktop app's computer-use socket (packages/desktop/src-tauri/src/computer/): the same lines of
// JSON-RPC, answered from maps a test fills. Tests of the node's link, core `Computers` and the `computer` plugin use it.

import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ComputerActivity, ComputerApp, ComputerElement, ComputerKeyInfo, ComputerPicture, ComputerScreenAt, ComputerStatus, ComputerTree } from "@piomio/shared";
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

export async function startFakeComputer(o: { dir?: string; apps?: FakeApp[]; frameWaitMs?: number } = {}): Promise<FakeComputer> {
  const dir = o.dir ?? mkdtempSync(join(tmpdir(), "pc-"));
  const sock = join(dir, "s");
  const token = randomBytes(16).toString("hex");
  const wait = o.frameWaitMs ?? 30;
  const failing = new Map<string, string>();
  const person = new Map<string, number>();
  const events: Array<{ seq: number; event: ComputerActivity }> = [];
  const sockets = new Set<Socket>();
  let seq = 1;
  let frameSeq = 1;
  let server: Server | undefined;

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
    status: { version: 1, permissions: { screen: true, accessibility: true }, locked: false, control: false },
    keys: new Map(),
    screenAt: {},
    allowControl: true,
    hellos: 0,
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
            return { version: 1, platform: "darwin" };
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
