// End-to-end: an agent's library. Files the person sends, files the agent sends (send_files), pictures it shows and
// pages it makes all land in GET /api/library; the agent finds them again (library_find), opens them in another
// workspace (library_open) and sends them again; a sent document reaches the channels as a file.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { freePort } from "@piomio/testkit";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hub, loadConfig } from "../src/index.ts";

const fixtures = join(import.meta.dirname, "fixtures");
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489", "hex");
const PDF = Buffer.from("%PDF-1.4\n% a contract\n");

async function until<T>(fn: () => Promise<T | undefined | false> | T | undefined | false, what: string, timeoutMs = 15_000): Promise<T> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const v = await fn();
    if (v) return v as T;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`timed out waiting for ${what}`);
}

describe("an agent's library", () => {
  let hub: Hub;
  let base = "";
  let cookie = "";
  let csrf = "";
  let conv = "";
  let root = "";
  const sent: any[] = [];

  const req = async (method: string, path: string, body?: unknown, raw?: { data: Buffer; type: string }) => {
    const r = await fetch(base + path, {
      method,
      headers: {
        origin: base,
        ...(raw ? { "content-type": raw.type } : body !== undefined ? { "content-type": "application/json" } : {}),
        ...(cookie ? { cookie } : {}),
        ...(csrf ? { "x-csrf": csrf } : {}),
      },
      body: raw ? new Uint8Array(raw.data) : body === undefined ? undefined : JSON.stringify(body),
    });
    const sc = r.headers.get("set-cookie");
    if (sc) cookie = sc.split(";")[0];
    return r;
  };
  const json = async (method: string, path: string, body?: unknown, raw?: { data: Buffer; type: string }) => {
    const r = await req(method, path, body, raw);
    if (r.status >= 400) throw new Error(`${method} ${path} → ${r.status} ${await r.text()}`);
    return r.json();
  };
  const ctx = (over: Record<string, unknown> = {}) =>
    ({ sessionId: "s", agentId: "assistant", conversationId: conv, callId: "c", tainted: false, background: false, machineId: "local", workspace: hub.runner.workspacePath({ agentId: "assistant", conversationId: conv }), ...over }) as any;
  const tool = (name: string, input: unknown, over: Record<string, unknown> = {}) => hub.tools.get(name)!.invoke(input, ctx(over));
  const said = (r: any) => r.content.map((c: any) => c.text).join("\n");
  const library = (q = "") => json("GET", `/api/library?agent=assistant${q}`);

  /** Send `CALL tool args` and return the assistant reply once it is complete. */
  const call = async (name: string, args: unknown) => {
    const m = await json("POST", `/api/conversations/${conv}/messages`, { text: `CALL ${name} ${JSON.stringify(args)}` });
    return until(async () => {
      const msgs: any[] = await json("GET", `/api/conversations/${conv}/messages`);
      const after = msgs.slice(msgs.findIndex((x) => x.id === m.id) + 1);
      return after.find((x) => x.role === "assistant" && x.status === "complete" && x.parts.some((p: any) => p.type === "text" && p.text.startsWith("tool said:")));
    }, `reply to ${name}`);
  };

  beforeAll(async () => {
    const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    const config = loadConfig(
      { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" },
      { dataDir: mkdtempSync(join(tmpdir(), "owl-library-hub-")), builtinPluginsDirs: [join(fixtures, "plugins")], builtinAgentsDir: join(fixtures, "agents") },
    );
    hub = new Hub(config);
    await hub.start();
    base = config.publicUrl;
    root = join(config.dataDir, "workspaces");
    await until(() => hub.brains.has("fake@local"), "the fake brain");
    await json("POST", "/api/auth/setup", { token: hub.auth.setupToken, password: "integration-pass-1" });
    const boot = await json("GET", "/api/bootstrap");
    csrf = boot.csrf;
    conv = boot.mainConversationId;
    hub.channels.register("phone", "Phone", "phone-test", { closed: false, request: async (_m: string, p: any) => (sent.push(p.message), {}) } as any);
    const ws = hub.runner.workspacePath({ agentId: "assistant", conversationId: conv });
    mkdirSync(ws, { recursive: true });
    writeFileSync(join(ws, "chart.png"), PNG);
    writeFileSync(join(ws, "report.txt"), "Q3 report");
  });

  afterAll(async () => {
    await hub?.stop();
  });

  it("holds what the person sent", async () => {
    const part = await json("POST", `/api/conversations/${conv}/attachments?name=contract.pdf&type=application/pdf`, undefined, { data: PDF, type: "application/octet-stream" });
    await json("POST", `/api/conversations/${conv}/messages`, { text: "here is the contract", attachments: [part.path] });
    const lib = await library();
    expect(lib.items[0]).toMatchObject({ kind: "file", from: "person", name: "contract.pdf", path: part.path, mimeType: "application/pdf", agentId: "assistant", conversationId: conv });
    expect(lib.more).toBe(false);
  });

  it("send_files puts the agent's file in the chat, the library and the channels", async () => {
    sent.length = 0;
    const reply = await call("send_files", { files: [{ path: "report.txt", name: "Q3 report.txt" }] });
    expect(reply.parts.find((p: any) => p.type === "tool_result").isError).toBeFalsy();
    const part = reply.parts.find((p: any) => p.type === "attachment");
    expect(part).toMatchObject({ name: "Q3 report.txt", mimeType: "text/plain", size: 9, path: `assistant/${conv}/attachments/Q3 report.txt` });
    // A copy: the agent may change or delete its own file, the library keeps what was sent.
    expect(readFileSync(join(root, part.path), "utf8")).toBe("Q3 report");
    const out = await until(() => sent.find((m) => m.media), "the mirrored reply with the file");
    expect(out.media).toEqual([{ kind: "file", data: Buffer.from("Q3 report").toString("base64"), mimeType: "text/plain", name: "Q3 report.txt" }]);
    const lib = await library("&kind=file");
    expect(lib.items.map((it: any) => [it.name, it.from])).toEqual([
      ["Q3 report.txt", "agent"],
      ["contract.pdf", "person"],
    ]);
  });

  it("pictures the agent showed and pages it made are there too, once each", async () => {
    await call("show_images", { images: [{ path: "chart.png", caption: "Sales" }] });
    await call("show_images", { images: [{ path: "chart.png", caption: "Sales again" }] });
    const page = hub.pages.create({ title: "Trip plan", summary: "Three days in Rome", code: "export default function P() { return null }", data: {} }, { agentId: "assistant", conversationId: conv });
    const lib = await library();
    const media = lib.items.filter((it: any) => it.kind === "media");
    expect(media).toHaveLength(1);
    expect(media[0]).toMatchObject({ from: "agent", src: `file:assistant/${conv}/chart.png`, path: `assistant/${conv}/chart.png`, caption: "Sales again" });
    expect(lib.items.find((it: any) => it.kind === "page")).toMatchObject({ id: `page:${page.id}`, name: "Trip plan", caption: "Three days in Rome", pageId: page.id });
    expect((await library("&q=rome")).items.map((it: any) => it.name)).toEqual(["Trip plan"]);
    expect((await library("&q=CONTRACT")).items.map((it: any) => it.name)).toEqual(["contract.pdf"]);
    // Paging: older than the newest item.
    const older = await library(`&limit=1&before=${encodeURIComponent(lib.items[0].at)}`);
    expect(older.items).toHaveLength(1);
    expect(older.more).toBe(true);
    // Another agent's library does not hold them.
    expect((await json("GET", "/api/library?agent=nobody")).items).toEqual([]);
  });

  it("the agent finds, opens and sends again what came before", async () => {
    const found = said(await tool("library_find", { query: "contract" }));
    const ref = /ref: (\S+)/.exec(found)![1];
    expect(found).toMatch(/\[file\] "contract\.pdf" \(application\/pdf, 22 B\), from the person/);

    // In a task of its own, the file comes into the task's folder.
    const task = hub.store.createTask({ agentId: "assistant", title: "Review", goal: "x", createdBy: "agent", background: false, parentConversationId: conv });
    const taskWs = hub.runner.workspacePath({ agentId: "assistant", taskId: task.id, conversationId: task.conversationId });
    mkdirSync(taskWs, { recursive: true });
    const opened = said(await tool("library_open", { refs: [ref, "elsewhere/x.pdf"] }, { workspace: taskWs, conversationId: task.conversationId, taskId: task.id }));
    expect(opened).toContain(`${ref}: attachments/contract.pdf`);
    expect(opened).toMatch(/elsewhere\/x\.pdf: not in your library/);
    expect(readFileSync(join(taskWs, "attachments", "contract.pdf"))).toEqual(PDF);

    // Sent again by its ref: the same file, no second copy.
    const again = await tool("send_files", { files: [{ path: ref }] });
    expect(again.isError).toBeFalsy();
    const kind = (await library("&kind=file")).items.filter((it: any) => it.name === "contract.pdf");
    expect(kind).toHaveLength(1);
    expect(existsSync(join(root, `assistant/${conv}/attachments/contract (2).pdf`))).toBe(false);
  });

  it("a project task sends files from its working copy and from its own folder", async () => {
    // A project task works in <dataDir>/worktrees/<project>/<task>, beside its own folder under the workspaces.
    const worktree = join(root, "..", "worktrees", "prj_1", "t_1");
    const own = hub.runner.workspacePath({ agentId: "assistant", taskId: "t_1", conversationId: conv });
    mkdirSync(join(worktree, "dist"), { recursive: true });
    mkdirSync(own, { recursive: true });
    writeFileSync(join(worktree, "dist", "site.tgz"), "archive");
    writeFileSync(join(worktree, "shot.png"), PNG);
    writeFileSync(join(own, "notes.txt"), "notes");
    const task = { workspace: worktree, taskId: "t_1" };

    const sent = await tool("send_files", { files: [{ path: "dist/site.tgz" }, { path: join(worktree, "dist", "site.tgz"), name: "again.tgz" }, { path: join(own, "notes.txt") }] }, task);
    expect(said(sent)).toMatch(/3 files in the chat \(site\.tgz, again\.tgz, notes\.txt\)/);
    expect(sent.isError).toBeFalsy();
    expect(readFileSync(join(root, "assistant", "t_1", "attachments", "site.tgz"), "utf8")).toBe("archive");

    // A picture from the working copy is shown from a copy in the chat's files: worktrees are not served.
    const shown = await tool("show_images", { images: [{ path: "shot.png" }] }, task);
    expect(shown.isError, said(shown)).toBeFalsy();
    expect(readFileSync(join(root, "assistant", "t_1", "attachments", "shot.png")).equals(PNG)).toBe(true);

    // Another task's working copy, and anything else on the disk, stay out of reach.
    const other = join(root, "..", "worktrees", "prj_1", "t_2");
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, "secret.txt"), "x");
    symlinkSync(join(root, "..", "piomio.db"), join(worktree, "link.db"));
    for (const path of [join(other, "secret.txt"), "../t_2/secret.txt", join(root, "..", "piomio.db"), "link.db"]) {
      const r = await tool("send_files", { files: [{ path }] }, task);
      expect(r.isError, path).toBe(true);
      expect(said(r)).toMatch(/outside your workspace|no such file/);
    }
  });

  it("a project task on another computer is told where to put a file, at once", async () => {
    const t0 = Date.now();
    const r = await tool("send_files", { files: [{ path: "dist/site.tgz" }] }, { workspace: "/srv/piomio/projects/prj_1/t_1", taskId: "t_1", machineId: "mach_away" });
    expect(r.isError).toBe(true);
    expect(said(r)).toMatch(/working copy on this computer, which is not copied to the hub\. Copy it into your task's own folder/);
    expect(Date.now() - t0).toBeLessThan(5_000);
    // From its own folder there (the hub has a copy of that one) the file goes: named in full, as that computer has it.
    const own = await tool("send_files", { files: [{ path: "/srv/piomio/assistant/t_1/notes.txt" }] }, { workspace: "/srv/piomio/projects/prj_1/t_1", taskId: "t_1", machineId: "mach_away" });
    expect(own.isError, said(own)).toBeFalsy();
  });

  it("task_delegate hands files over with the task", async () => {
    const made = await tool("task_delegate", { goal: "Check the report", title: "Report check", files: ["report.txt"] });
    expect(made.isError, said(made)).toBeFalsy();
    const id = /Task created: (\S+)/.exec(said(made))![1];
    const task = hub.store.getTask(id)!;
    const [opening] = hub.store.listMessages(task.conversationId, { limit: 5 });
    expect(opening.parts.find((p: any) => p.type === "attachment")).toMatchObject({ name: "report.txt", size: 9 });
    // Its first turn finds the file in its own folder.
    const file = join(root, "assistant", id, "attachments", "report.txt");
    await until(() => existsSync(file), "the file in the task's folder");
    expect(readFileSync(file, "utf8")).toBe("Q3 report");

    const bad = await tool("task_delegate", { goal: "Check it", files: ["missing.pdf"] });
    expect(bad.isError).toBe(true);
    expect(said(bad)).toMatch(/No task created.*no such file/);
    const many = await tool("task_delegate", { goal: "Check it", files: Array.from({ length: 11 }, () => "report.txt") });
    expect(said(many)).toMatch(/At most 10 files with a task/);
  });

  it("a task put off before its first turn still starts from its goal, with its files", async () => {
    // Every brain at its limit: the task waits without having heard a word.
    for (const ref of new Set(hub.brains.list().flatMap((b: any) => [b.ref, b.ref.replace(/:[^@]*/, "")])))
      hub.db.prepare("insert or replace into brain_limits(brain_ref, until, detail) values (?,?,?)").run(ref, "2099-01-01T00:00:00.000Z", "limit");
    const made = await tool("task_delegate", { goal: "Unpack the archive", title: "Unpack", files: "report.txt" });
    const id = /Task created: (\S+)/.exec(said(made))![1];
    await until(() => hub.store.getTask(id)?.status === "paused", "the task put off");
    hub.db.exec("delete from brain_limits");
    hub.store.updateTask(id, { resumeAt: new Date().toISOString() });
    (hub.runner as any).scheduleTasks();
    const file = join(root, "assistant", id, "attachments", "report.txt");
    await until(() => existsSync(file), "the file in the task's folder");
    const reply = await until(() => hub.store.listMessages(hub.store.getTask(id)!.conversationId, { limit: 10 }).find((m: any) => m.role === "assistant" && m.status === "complete"), "the task's first reply");
    expect(JSON.stringify(reply.parts)).not.toContain("Continue working on the task");
  });

  it("send_files refuses files outside the workspace, missing ones and too many", async () => {
    for (const [input, why] of [
      [{ files: [{ path: "../../../piomio.db" }] }, /outside your workspace|no such file/],
      [{ files: [{ path: "missing.pdf" }] }, /no such file/],
      [{ files: [{ name: "x" }] }, /give path/],
      [{ files: Array.from({ length: 11 }, () => ({ path: "report.txt" })) }, /At most 10/],
    ] as const) {
      const r = await tool("send_files", input);
      expect(r.isError, JSON.stringify(input).slice(0, 60)).toBe(true);
      expect(said(r)).toMatch(why);
    }
  });
});
