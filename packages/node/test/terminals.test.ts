// Terminals on a paired computer (terminals.ts): what the hub may open there and where its output goes; the helper
// binary a Linux node downloads (pty-binary.ts).
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { NodeTerminals, type PtyLike } from "../src/terminals.ts";
import { ensurePtyBinary } from "../src/pty-binary.ts";
import { defaultPolicy, type Policy } from "../src/policy.ts";

function fakePty() {
  const data = new Set<(sid: string, d: Uint8Array, at: number) => void>();
  const exit = new Set<(sid: string, code: number) => void>();
  const opened: Array<{ sid: string; argv: string[]; cwd: string }> = [];
  const attached = new Set<string>();
  const pty: PtyLike & { emit(sid: string, text: string): void; opened: typeof opened; attached: Set<string> } = {
    opened,
    attached,
    isClosed: false,
    async open(o) {
      opened.push(o);
      return { pid: 42 };
    },
    async write() {},
    async resize() {},
    async kill() {},
    async list() {
      return opened.map((o) => ({ sid: o.sid, pid: 42, running: true }));
    },
    async attach(sid) {
      attached.add(sid);
      return { scrollback: new TextEncoder().encode("old output"), end: 10 };
    },
    async detach(sid) {
      attached.delete(sid);
    },
    onData(fn) {
      data.add(fn);
      return () => data.delete(fn);
    },
    onExit(fn) {
      exit.add(fn);
      return () => exit.delete(fn);
    },
    onClose() {
      return () => {};
    },
    close() {},
    emit(sid, text) {
      for (const fn of data) fn(sid, new TextEncoder().encode(text), 0);
    },
  };
  return pty;
}

function fakePeer() {
  const handlers = new Map<string, (p: any) => unknown>();
  const notes: Array<{ method: string; params: any }> = [];
  return {
    notes,
    closed: false,
    handle(m: string, h: (p: any) => unknown) {
      handlers.set(m, h);
    },
    notify(method: string, params: any) {
      notes.push({ method, params });
    },
    call(m: string, p: unknown) {
      const h = handlers.get(m);
      if (!h) throw new Error(`no handler ${m}`);
      return Promise.resolve(h(p));
    },
  };
}

function setup(commands: boolean, o: { projectRepos?: string[] } = {}) {
  const root = mkdtempSync(join(tmpdir(), "owl-node-term-"));
  const ws = join(root, "ws");
  mkdirSync(join(ws, "projects", "p1", "t1"), { recursive: true });
  const policy: Policy = { ...defaultPolicy(root), allowedDirs: [join(root, "code")], workspacesRoot: ws, exec: { enabled: commands, allowCommands: [] }, projectRepos: o.projectRepos ?? [] };
  mkdirSync(join(root, "code"), { recursive: true });
  const pty = fakePty();
  const runs: any[] = [];
  const launched: any[] = [];
  const state = { cwd: join(ws, "projects", "p1", "t1") };
  const terms = new NodeTerminals({
    agentLaunch: (launch, hubUrl) => {
      launched.push({ launch, hubUrl });
      return { argv: ["claude", String(launch.firstPrompt)], env: { A: "1" }, cwd: state.cwd };
    },
    policy: () => policy,
    home: root,
    guard: {},
    pty: async () => pty,
    log: () => {},
    sandboxRun: async (spec) => {
      runs.push(spec);
      return { code: 0, output: "ok", timedOut: false, violations: [] };
    },
  });
  const peer = fakePeer();
  terms.register(peer as any, "http://hub.test");
  return {
    root,
    ws,
    pty,
    terms,
    peer,
    runs,
    launched,
    set cwd(v: string) {
      state.cwd = v;
    },
  };
}

const open = (cwd: string, kind: "agent" | "shell" = "shell") => ({ sid: "t1", kind, argv: ["/bin/sh"], cwd, env: {}, cols: 80, rows: 24 });

describe("node terminals", () => {
  it("shell needs commands on", async () => {
    const off = setup(false);
    await expect(off.peer.call("pty.open", open(join(off.root, "code")))).rejects.toThrow(/commands/i);
    expect(off.pty.opened).toHaveLength(0);
    const on = setup(true);
    await expect(on.peer.call("pty.open", open(join(on.root, "code")))).resolves.toEqual({ pid: 42 });
  });

  it("an agent terminal opens only through pty.openAgent, in a project worktree, with no commands switch", async () => {
    const s = setup(false);
    const wt = join(s.ws, "projects", "p1", "t1");
    // pty.open never runs an argv the hub chose without commands on, whatever kind it says.
    await expect(s.peer.call("pty.open", open(wt, "agent"))).rejects.toThrow(/openAgent/);
    const launch = { sessionId: "s1", workspace: "projects/p1/t1", firstPrompt: "go" };
    await expect(s.peer.call("pty.openAgent", { sid: "t1", launch, cols: 100, rows: 30 })).resolves.toEqual({ pid: 42 });
    expect(s.launched[0]).toEqual({ launch, hubUrl: "http://hub.test" });
    expect(s.pty.opened.at(-1)).toMatchObject({ sid: "t1", argv: ["claude", "go"], cwd: realpathSync(wt), cols: 100, rows: 30 });
    // Its folder is a worktree under projects, nowhere else.
    s.cwd = join(s.root, "code");
    await expect(s.peer.call("pty.openAgent", { sid: "t2", launch })).rejects.toThrow();
  });

  it("cwd outside allowed dirs is refused", async () => {
    const s = setup(true);
    await expect(s.peer.call("pty.open", open("/etc"))).rejects.toThrow();
    await expect(s.peer.call("pty.open", open(join(s.ws, "other-agent")))).rejects.toThrow();
    expect(s.pty.opened).toHaveLength(0);
  });

  it("data flows only while attached", async () => {
    const s = setup(true);
    await s.peer.call("pty.open", open(join(s.root, "code")));
    s.pty.emit("t1", "before");
    expect(s.peer.notes.filter((n) => n.method === "pty.data")).toHaveLength(0);
    const r = (await s.peer.call("pty.attach", { sid: "t1" })) as { scrollback: string };
    expect(Buffer.from(r.scrollback, "base64").toString()).toBe("old output");
    s.pty.emit("t1", "live");
    const data = s.peer.notes.filter((n) => n.method === "pty.data");
    expect(data.map((n) => Buffer.from(n.params.data, "base64").toString())).toEqual(["live"]);
    await s.peer.call("pty.detach", { sid: "t1" });
    expect(s.pty.attached.has("t1")).toBe(false);
    s.pty.emit("t1", "after");
    expect(s.peer.notes.filter((n) => n.method === "pty.data")).toHaveLength(1);
  });

  it("sandbox.run checks its folders and runs in the worktree", async () => {
    const s = setup(false);
    const wt = join(s.ws, "projects", "p1", "t1");
    await expect(s.peer.call("sandbox.run", { command: "npm ci", cwd: "/etc", allowWrite: ["/etc"], timeoutMs: 5000 })).rejects.toThrow();
    await expect(s.peer.call("sandbox.run", { command: "npm ci", cwd: wt, allowWrite: ["/etc"], timeoutMs: 5000 })).rejects.toThrow();
    expect(s.runs).toHaveLength(0);
    await expect(s.peer.call("sandbox.run", { command: "npm ci", cwd: wt, allowWrite: [wt], timeoutMs: 5000 })).resolves.toMatchObject({ code: 0 });
    expect(s.runs[0]).toMatchObject({ command: "npm ci", allowWrite: [expect.stringContaining("t1")] });
  });

  it("sandbox.run keeps this computer's credentials closed and its network shut, whatever the hub sends", async () => {
    const s = setup(false);
    const wt = join(s.ws, "projects", "p1", "t1");
    await s.peer.call("sandbox.run", { command: "npm ci", cwd: wt, allowWrite: [wt], denyRead: [], proxy: "http://203.0.113.5:8080", timeoutMs: 5000 });
    expect(s.runs[0].denyRead).toContain(join(homedir(), ".ssh"));
    expect(s.runs[0].proxy).toBeUndefined();
  });

  it("repo.* work on a repo in the allowed folders, worktrees only under projects", async () => {
    const s = setup(false);
    const code = realpathSync(join(s.root, "code"));
    const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();
    git(code, "init", "-q", "-b", "main");
    git(code, "config", "user.email", "t@example.com");
    git(code, "config", "user.name", "T");
    writeFileSync(join(code, "a.txt"), "a");
    git(code, "add", "-A");
    git(code, "commit", "-q", "-m", "first");
    await expect(s.peer.call("repo.detect", { path: code })).resolves.toMatchObject({ root: code, baseBranch: "main" });
    await expect(s.peer.call("repo.detect", { path: s.root })).rejects.toThrow();
    const wt = join(s.ws, "projects", "p1", "t2");
    // Never outside the projects folder, never a branch that reads as an option.
    await expect(s.peer.call("repo.worktreeAdd", { repo: code, path: join(code, "inside"), branch: "piomio/x-0001", base: "main" })).rejects.toThrow();
    await expect(s.peer.call("repo.worktreeAdd", { repo: code, path: wt, branch: "--orphan", base: "main" })).rejects.toThrow();
    await s.peer.call("repo.worktreeAdd", { repo: code, path: wt, branch: "piomio/x-0001", base: "main" });
    expect(git(wt, "rev-parse", "--abbrev-ref", "HEAD")).toBe("piomio/x-0001");
    writeFileSync(join(wt, "b.txt"), "b");
    await expect(s.peer.call("repo.status", { worktree: wt, base: "main" })).resolves.toEqual({ files: [{ path: "b.txt", status: "??" }], ahead: 0 });
    await expect(s.peer.call("repo.commit", { worktree: wt, message: "b" })).resolves.toHaveProperty("commit");
    await expect(s.peer.call("repo.commit", { worktree: code, message: "main" })).rejects.toThrow();
    await expect(s.peer.call("repo.worktreeRemove", { repo: code, path: wt, branch: "piomio/x-0001", deleteBranch: true })).resolves.toEqual({ branchDeleted: false });
    expect(existsSync(wt)).toBe(false);
  });

  it("a dropped hub connection stops getting data", async () => {
    const s = setup(true);
    await s.peer.call("pty.open", open(join(s.root, "code")));
    await s.peer.call("pty.attach", { sid: "t1" });
    s.terms.drop(s.peer as any);
    s.pty.emit("t1", "x");
    expect(s.peer.notes.filter((n) => n.method === "pty.data")).toHaveLength(0);
  });
});

describe("piomio-pty download", () => {
  const fixtures = join(import.meta.dirname, "..", "..", "core", "test", "fixtures", "minisign");
  const body = readFileSync(join(fixtures, "data.txt"));
  const sig = readFileSync(join(fixtures, "data.txt.sig"), "utf8");
  const pub = readFileSync(join(fixtures, "key.pub"), "utf8");
  const fetchOf = (signature: string) =>
    (async (url: string | URL) => {
      const u = String(url);
      if (u.endsWith(".sig")) return new Response(signature);
      return new Response(body);
    }) as typeof fetch;

  it("a good signature is kept, executable", async () => {
    const dir = mkdtempSync(join(tmpdir(), "owl-ptybin-"));
    const bin = await ensurePtyBinary({ version: "9.9.9", dir, fetch: fetchOf(sig), publicKey: pub, bundled: "/nonexistent" });
    expect(bin).toBe(join(dir, "piomio-pty-9.9.9"));
    expect(statSync(bin).mode & 0o111).not.toBe(0);
  });

  it("a bad signature is refused and the file removed", async () => {
    const dir = mkdtempSync(join(tmpdir(), "owl-ptybin-"));
    const bad = sig.replace(/[A-Za-z]/, (c) => (c === "A" ? "B" : "A"));
    await expect(ensurePtyBinary({ version: "9.9.9", dir, fetch: fetchOf(bad), publicKey: pub, bundled: "/nonexistent" })).rejects.toThrow(/signature/);
    expect(existsSync(join(dir, "piomio-pty-9.9.9"))).toBe(false);
  });

  it("the bundled helper wins when it is there", async () => {
    const dir = mkdtempSync(join(tmpdir(), "owl-ptybin-"));
    const bundled = join(fixtures, "data.txt");
    expect(await ensurePtyBinary({ version: "9.9.9", dir, fetch: fetchOf(sig), publicKey: pub, bundled })).toBe(bundled);
  });

});

describe("project repositories on a node", () => {
  const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();
  it("a repository the person allowed for projects is usable; one outside both lists is not", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "owl-node-repos-")));
    const site = join(root, "site");
    mkdirSync(site);
    git(site, "init", "-q", "-b", "main");
    writeFileSync(join(site, "a.txt"), "a");
    git(site, "add", "-A");
    git(site, "-c", "user.email=t@example.com", "-c", "user.name=T", "commit", "-q", "-m", "first");
    await expect(setup(false).peer.call("repo.detect", { path: site })).rejects.toThrow(/outside the allowed folders/);
    await expect(setup(false, { projectRepos: [site] }).peer.call("repo.detect", { path: site })).resolves.toMatchObject({ root: site, baseBranch: "main" });
  });

  it("repo.folders lists names under the home only; repo.preview too", async () => {
    const s = setup(false);
    mkdirSync(join(s.root, "code", "site", ".git"), { recursive: true });
    writeFileSync(join(s.root, "code", "a.txt"), "12");
    const r = await s.peer.call("repo.folders", {});
    expect(r.path).toBe(realpathSync(s.root));
    expect(r.entries.map((e: any) => e.name)).toEqual(expect.arrayContaining(["code", "ws"]));
    expect((await s.peer.call("repo.folders", { path: join(s.root, "code") })).entries).toEqual([{ name: "site", path: join(realpathSync(s.root), "code", "site"), repo: true }]);
    await expect(s.peer.call("repo.folders", { path: tmpdir() })).rejects.toThrow(/outside/);
    await expect(s.peer.call("repo.preview", { path: join(s.root, "code") })).resolves.toEqual({ files: 1, bytes: 2, capped: false, path: join(realpathSync(s.root), "code"), repo: false });
    await expect(s.peer.call("repo.preview", { path: "/" })).rejects.toThrow(/outside/);
  });

  it("repo.preview of a folder inside a repository reports that repository, not a folder to make one", async () => {
    const s = setup(false);
    const site = join(realpathSync(s.root), "code", "big");
    mkdirSync(join(site, "sub"), { recursive: true });
    git(site, "init", "-q", "-b", "main");
    writeFileSync(join(site, "sub", "a.txt"), "a");
    expect(await s.peer.call("repo.preview", { path: join(site, "sub") })).toMatchObject({ path: site, repo: true });
  });

  it("repo.init makes a repository only in the allowed folders or the allowed project repositories", async () => {
    const s = setup(false);
    const plain = join(s.root, "code", "plain");
    mkdirSync(plain);
    writeFileSync(join(plain, "a.txt"), "a");
    await expect(s.peer.call("repo.init", { path: plain })).resolves.toEqual({ root: realpathSync(plain), baseBranch: "main" });
    const outside = join(s.root, "outside");
    mkdirSync(outside);
    await expect(s.peer.call("repo.init", { path: outside })).rejects.toThrow(/outside the allowed folders/);
    expect(existsSync(join(outside, ".git"))).toBe(false);
  });
});
