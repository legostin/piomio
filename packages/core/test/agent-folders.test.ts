// An agent's project folders (agent-folders.ts): kept in its file, opened only with the person's yes, never the home,
// the system, the person's credentials or the hub's data; its brains on that computer read and write them without
// asking (the sandbox and native_permission), and its prompt says where each project is.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { Approval } from "@piomio/shared";
import { freePort } from "@piomio/testkit";
import { Hub, loadConfig } from "../src/index.ts";
import { agentFromMarkdown, agentMoved, agentToMarkdown } from "../src/agents.ts";
import { checkLocalFolder, folderLine, foldersOn, localFolders, parseFolders } from "../src/agent-folders.ts";
import { confinement, decideNative, staysIn } from "../src/native-permissions.ts";
import { buildSystemPrompt } from "../src/prompt.ts";

const fixtures = join(import.meta.dirname, "fixtures");

describe("project folders in an agent's file", () => {
  it("are read from the frontmatter, written back, and follow a computer paired again", () => {
    const a = agentFromMarkdown(
      "dev",
      "---\nname: Dev\nfolders:\n  - { name: Site, path: /work/site, note: the shop }\n  - { name: Thesis, path: D:/Thesis, machine: pc }\n  - { path: /no-name }\n---\nHi\n",
      "user",
    );
    expect(a.folders).toEqual([
      { name: "Site", path: "/work/site", note: "the shop" },
      { name: "Thesis", path: "D:/Thesis", machine: "pc" },
    ]);
    expect(agentFromMarkdown("dev", agentToMarkdown(a), "user").folders).toEqual(a.folders);
    expect(agentMoved(a, "pc", "pc2")?.folders?.[1].machine).toBe("pc2");
    expect(parseFolders("nope")).toBeUndefined();
    expect(agentFromMarkdown("x", "---\nname: X\n---\n", "user").folders).toBeUndefined();
  });

  it("are for reading and writing, or (access: read) for reading only", () => {
    const a = agentFromMarkdown(
      "dev",
      "---\nname: Dev\nfolders:\n  - { name: Notes, path: /work/notes, access: read }\n  - { name: Site, path: /work/site, access: write }\n  - { name: Odd, path: /work/odd, access: everything }\n---\nHi\n",
      "user",
    );
    // Writing is what a folder was before there were two lists: it is not written down.
    expect(a.folders).toEqual([{ name: "Notes", path: "/work/notes", access: "read" }, { name: "Site", path: "/work/site" }, { name: "Odd", path: "/work/odd" }]);
    expect(agentFromMarkdown("dev", agentToMarkdown(a), "user").folders).toEqual(a.folders);
    expect(folderLine(a.folders![0])).toBe("Notes: /work/notes, read only");
    expect(folderLine({ name: "Notes", path: "/n", access: "read", note: "my notes" })).toBe("Notes: /n, read only (my notes)");
  });

  it("are on the computer they name, the hub's own when they name none", () => {
    const f = [{ name: "a", path: "/a" }, { name: "b", path: "/b", machine: "pc" }, { name: "c", path: "/c", machine: "mac-replica" }];
    expect(foldersOn(f, "local", "local").map((x) => x.name)).toEqual(["a"]);
    expect(foldersOn(f, "local", "mac-replica").map((x) => x.name)).toEqual(["a", "c"]);
    expect(foldersOn(f, "pc", "local").map((x) => x.name)).toEqual(["b"]);
  });
});

describe("which folders may open", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "owl-folders-")));
  const home = join(root, "home");
  const dataDir = join(home, "Library", "Piomio");
  for (const d of [join(home, "code", "site"), join(home, ".ssh"), dataDir]) mkdirSync(d, { recursive: true });
  const check = (p: string) => checkLocalFolder(p, { dataDir, home });

  it("a project's own folder, by its real path; ~ is the home", () => {
    expect(check("~/code/site")).toEqual({ path: join(home, "code", "site") });
    expect(check(join(home, "code", "site", "."))).toEqual({ path: join(home, "code", "site") });
  });

  it("split into what is only read and what is written too, each as it is on this computer now", () => {
    mkdirSync(join(home, "notes"), { recursive: true });
    expect(localFolders([{ name: "Site", path: "~/code/site" }, { name: "Notes", path: join(home, "notes"), access: "read" }, { name: "Gone", path: "~/nope", access: "read" }, { name: "Keys", path: "~/.ssh", access: "read" }], { dataDir, home })).toEqual({
      write: [join(home, "code", "site")],
      read: [join(home, "notes")],
    });
  });

  it("never the home or above it, the hub's data, the person's credentials, the system, or a missing or relative path", () => {
    for (const p of ["~", home, root, "/", join(home, "Library"), dataDir, join(dataDir, "workspaces"), join(home, ".ssh"), "/usr/local", "/etc", "code/site", "~/nope"]) {
      expect("error" in check(p), p).toBe(true);
    }
    // In English for the agent, and by a code for the person's own language.
    expect(check("~/nope")).toEqual({ code: "missing", params: { path: "~/nope" }, error: "There is no folder ~/nope on this computer." });
    expect(check("~")).toMatchObject({ code: "wide" });
    expect(check(join(home, ".ssh"))).toMatchObject({ code: "credentials" });
  });
});

describe("a project folder for the agent's brains", () => {
  const home = homedir();
  const ws = "/data/workspaces/dev/t1";
  const site = join(home, "code", "piomio-test-site");

  it("is in the sandbox's reads and writes", () => {
    const c = confinement("/data", ws, [], home, [site]);
    expect(c.allowRead).toContain(site);
    expect(c.allowWrite).toContain(site);
  });

  it("is read and written without asking; the rest of the home still asks", () => {
    const scope = { workspace: ws, home, roots: [site], denied: confinement("/data", ws, [], home).denyRead };
    expect(decideNative({ kind: "write", tool: "Edit", path: join(site, "src", "a.ts") }, scope).decision).toBe("allow");
    expect(decideNative({ kind: "read", tool: "Read", path: join(site, "README.md") }, scope).decision).toBe("allow");
    expect(decideNative({ kind: "write", tool: "Edit", path: join(home, "code", "other", "a.ts") }, scope).decision).toBe("ask");
  });

  it("for reading only is in the sandbox's reads, is read without asking, and a change there still asks", () => {
    const notes = join(home, "Documents", "piomio-test-notes");
    const c = confinement("/data", ws, [], home, [site], [notes]);
    expect(c.allowRead).toEqual(expect.arrayContaining([site, notes]));
    expect(c.allowWrite).toContain(site);
    expect(c.allowWrite).not.toContain(notes);
    const scope = { workspace: ws, home, roots: [site], readRoots: [notes], readOnly: [notes], denied: c.denyRead };
    expect(decideNative({ kind: "read", tool: "Read", path: join(notes, "a.md") }, scope).decision).toBe("allow");
    expect(decideNative({ kind: "write", tool: "Edit", path: join(notes, "a.md") }, scope).decision).toBe("ask");
  });

  it("is named in the prompt, with the ones on other computers", () => {
    const agent = { id: "dev", name: "Dev", description: "", brains: [], initiative: 1 as const, tools: ["*"], skills: [], policyProfile: "default", budget: { backgroundRunsPerDay: 1 }, prompt: "", source: "user" };
    const p = buildSystemPrompt({
      agent,
      timezone: "UTC",
      language: "en",
      consoleUrl: "http://x",
      background: false,
      skills: [],
      nativeSkills: true,
      appended: [],
      folders: { here: [{ name: "Site", path: site, note: "the shop" }, { name: "Notes", path: "/n", access: "read" }], elsewhere: [{ name: "Thesis", path: "D:/Thesis", machine: "pc", computer: "PC" }] },
    });
    expect(p).toContain("- Notes: /n, read only");
    expect(p).toContain("marked read only");
    expect(p).toContain("## Your project folders");
    expect(p).toContain(`- Site: ${site} (the shop)`);
    expect(p).toContain('- Thesis: D:/Thesis, on "PC"');
    expect(p).toContain("hub_agent_folder_add");
  });
});

describe("a command outside the sandbox that only reads, in a folder the person opened for reading", () => {
  const home = homedir();
  const ws = "/data/workspaces/dev/t1";
  const site = join(home, "code", "piomio-test-site");
  const notes = join(home, "Documents", "piomio-test-notes");
  const scope = { workspace: ws, home, roots: [site], readRoots: [notes], readOnly: [notes], denied: confinement("/data", ws, [], home).denyRead };
  const out = (command: string, more: object = {}) => decideNative({ kind: "command", tool: "Bash", command, cwd: ws, ...more }, scope).decision;

  it("needs no yes when every path it names is there: the agent cannot have planted anything in such a folder", () => {
    for (const command of [
      `cd ${notes} && git log --oneline | head -3`,
      `cd ${notes}; grep -ri todo . | wc -l`,
      `cd ${notes}/drafts && cat a.md sub/b.md`,
      `cat ${notes}/a.md`,
      `ls -la ${notes}/sub | head -3`,
      `git -C ${notes} --no-pager diff --stat`,
      `cd "${notes}" && rg -n TODO src | sort | uniq -c`,
    ])
      expect(out(command), command).toBe("allow");
    // Codex says where its command runs; Claude Code's shell may stand anywhere in its folder.
    expect(out("/bin/zsh -lc 'git log --oneline | head -3'", { tool: "codex.command", cwd: notes, cwdKnown: true })).toBe("allow");
    expect(out("git log --oneline | head -3", { cwd: notes })).toBe("ask");
    // Codex standing in its own folder: a full path into the reading folder is still there, a relative one is not.
    expect(out(`/bin/zsh -lc 'cat ${notes}/a.md'`, { tool: "codex.command", cwd: ws, cwdKnown: true })).toBe("allow");
    expect(out("/bin/zsh -lc 'cat a.md'", { tool: "codex.command", cwd: ws, cwdKnown: true })).toBe("ask");
  });

  it("asks as before when it leaves the folder, cannot be placed, or reads what is not in its words", () => {
    for (const command of [
      "grep -i todo a.md",
      "git status",
      `cd ${notes} && cat ../other/x`,
      `cd ${notes} && cat /etc/hosts`,
      `cd ${notes} && cd .. && ls`,
      `cd ${notes} && ls *.md`,
      `cd ${notes} && grep -R todo .`,
      `cd ${notes} && rg -L todo`,
      `cd ${notes} && diff -r a b`,
      `cd ${notes} && diff --from-file=${home}/Documents/other/x a.md`,
      `cd ${notes} && grep -f${home}/Documents/other/x a.md`,
      `cd ${notes} && sort -T . a.md`,
      `cd ${notes} && jq -n 'import "credentials" as $c {search:"/x"}; $c'`,
      `cd ${notes} && git push`,
      `cd && cat .zshrc`,
      `ls ${home}`,
    ])
      expect(out(command), command).toBe("ask");
    expect(out(`cd ${notes} && git log`, { network: "example.com" })).toBe("ask");
  });

  it("asks in a folder the agent writes: there it could have left a link or a repository's settings", () => {
    for (const command of [`cd ${site} && git status`, `cd ${site} && cat README.md`, `cat ${site}/README.md`]) expect(out(command), command).toBe("ask");
    // A folder for reading inside one it writes is no better.
    const nested = { ...scope, readRoots: [join(site, "docs")], readOnly: [join(site, "docs")] };
    expect(decideNative({ kind: "command", tool: "Bash", command: `cat ${site}/docs/a.md`, cwd: ws }, nested).decision).toBe("ask");
  });

  it("follows a link out of the folder to where the file really is", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "piomio-read-folder-")));
    const [inside, outside] = [join(root, "notes"), join(root, "secret")];
    for (const d of [inside, outside]) mkdirSync(d);
    writeFileSync(join(outside, "key"), "k");
    writeFileSync(join(inside, "a.md"), "a");
    symlinkSync(outside, join(inside, "link"));
    const env = { home, tmp: tmpdir() };
    expect(staysIn(`cat ${inside}/a.md`, env, undefined, [inside])).toBe(true);
    expect(staysIn(`cd ${inside} && cat a.md`, env, undefined, [inside])).toBe(true);
    expect(staysIn(`cat ${inside}/link/key`, env, undefined, [inside])).toBe(false);
    expect(staysIn(`cd ${inside}/link && cat key`, env, undefined, [inside])).toBe(false);
    mkdirSync(join(inside, "sub"));
    expect(staysIn(`cd ${inside}/sub && cat ../a.md`, env, undefined, [inside])).toBe(true);
    expect(staysIn(`cd ${inside}/sub && cat ../../secret/key`, env, undefined, [inside])).toBe(false);
    expect(staysIn("cat a.md", env, inside, [inside])).toBe(true);
    expect(staysIn("cat link/key", env, inside, [inside])).toBe(false);
  });
});

describe("hub_agent_folder_add and hub_agent_folder_remove (integration)", () => {
  let hub: Hub;
  let ws = "";
  let site = "";
  const ctx = (agentId = "assistant") => ({ sessionId: "s1", agentId, callId: "c", tainted: false, background: false, workspace: ws, machineId: "local", conversationId: "c1" });
  const call = async (name: string, input: unknown, agentId?: string) => {
    const r = await hub.tools.get(name)!.invoke(input, ctx(agentId));
    return { text: r.content.map((c) => (c.type === "text" ? c.text : "")).join(""), error: !!r.isError };
  };
  /** The next approval card, answered by the person. */
  const answer = (decision: "approve" | "deny") =>
    new Promise<Approval>((resolve) => {
      const off = hub.bus.on("approval.created", (a: Approval) => {
        off?.();
        setTimeout(() => resolve(hub.approvals.resolve(a.id, decision, { via: "console" })), 10);
      });
    });

  beforeAll(async () => {
    const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    const dataDir = mkdtempSync(join(tmpdir(), "owl-folders-hub-"));
    const config = loadConfig(
      { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" },
      { dataDir, builtinPluginsDirs: [join(fixtures, "plugins")], builtinAgentsDir: join(fixtures, "agents") },
    );
    hub = new Hub(config);
    await hub.start();
    ws = join(dataDir, "workspaces", "assistant", "c1");
    mkdirSync(ws, { recursive: true });
    site = realpathSync(mkdtempSync(join(tmpdir(), "owl-site-")));
  });

  afterAll(async () => {
    await hub?.stop();
  });

  it("refuses a folder that may not open before any card", async () => {
    const r = await call("hub_agent_folder_add", { name: "Home", path: "~" });
    expect(r).toMatchObject({ error: true, text: expect.stringContaining("too wide") });
    expect((await call("hub_agent_folder_add", { name: "Data", path: hub.config.dataDir })).text).toContain("hub's own data");
    expect(hub.approvals.list().length).toBe(0);
  });

  it("opens the folder only after the person's yes on its card", async () => {
    const no = answer("deny");
    expect((await Promise.all([call("hub_agent_folder_add", { name: "Site", path: site }), no]))[0]).toMatchObject({ error: true, text: expect.stringContaining("declined") });
    expect(hub.agents.get("assistant")?.folders).toBeUndefined();

    const yes = answer("approve");
    const [r, card] = await Promise.all([call("hub_agent_folder_add", { name: "Site", path: site, note: "the shop" }), yes]);
    expect(card.summary).toContain(site);
    expect(card.summary).toContain("Site");
    expect(r.error).toBe(false);
    expect(hub.agents.get("assistant")?.folders).toEqual([{ name: "Site", path: site, note: "the shop" }]);
    expect(readFileSync(join(hub.config.dataDir, "agents", "assistant.md"), "utf8")).toContain(site);
    // The same name again replaces it.
    const again = answer("approve");
    await Promise.all([call("hub_agent_folder_add", { name: "site", path: site }), again]);
    expect(hub.agents.get("assistant")?.folders).toEqual([{ name: "site", path: site }]);
  });

  it("lets other agents change only their own folders", async () => {
    hub.saveAgent({ ...hub.agents.get("assistant")!, id: "dev", name: "Dev", folders: undefined }, "test");
    expect((await call("hub_agent_folder_remove", { folder: "Site", agent: "assistant" }, "dev")).text).toContain("only your own");
  });

  it("closes a folder by its name, without a card", async () => {
    expect((await call("hub_agent_folder_remove", { folder: "nope" })).text).toContain(`site: ${site}`);
    expect((await call("hub_agent_folder_remove", { folder: "Site" })).error).toBe(false);
    expect(hub.agents.get("assistant")?.folders).toBeUndefined();
  });

  it("opens a folder for reading only when asked so, and the card says the agent only reads it", async () => {
    const notes = realpathSync(mkdtempSync(join(tmpdir(), "owl-notes-")));
    expect((await call("hub_agent_folder_add", { name: "Notes", path: notes, access: "sometimes" })).text).toContain("access is read or write");
    const yes = answer("approve");
    const [r, card] = await Promise.all([call("hub_agent_folder_add", { name: "Notes", path: notes, access: "read" }), yes]);
    expect(card.summary).toContain(notes);
    expect(card.summary).toContain("only reads");
    expect(r.text).toContain("read it without asking");
    expect(r.text).not.toContain("read and write");
    expect(hub.agents.get("assistant")?.folders).toEqual([{ name: "Notes", path: notes, access: "read" }]);
    expect((await call("hub_agent_folder_remove", { folder: "Notes" })).error).toBe(false);
  });

  it("lets the person keep the two lists themselves, with no card: it is their own act", async () => {
    const base = hub.config.publicUrl;
    const send = (path: string, body: unknown, headers: Record<string, string> = {}) => fetch(base + path, { method: "POST", headers: { "content-type": "application/json", origin: base, ...headers }, body: JSON.stringify(body) });
    const setup = await send("/api/auth/setup", { token: hub.auth.setupToken, password: "agent-folders-test-pass" });
    const cookie = setup.headers.get("set-cookie")!.split(";")[0]!;
    const csrf = (await (await fetch(base + "/api/bootstrap", { headers: { cookie } })).json()).csrf as string;
    const post = (path: string, body: unknown) => send(path, body, { cookie, "x-csrf": csrf });
    const notes = realpathSync(mkdtempSync(join(tmpdir(), "owl-notes-")));
    const cards = hub.approvals.list().length;

    expect((await send("/api/agents/assistant/folders", { path: notes, access: "read" })).status).toBe(401);
    const added = await post("/api/agents/assistant/folders", { path: notes, access: "read" });
    expect(added.status).toBe(200);
    // Named after the folder when the person gave no name.
    expect((await added.json()).folders).toEqual([{ name: basename(notes), path: notes, access: "read" }]);
    expect(hub.agents.get("assistant")?.folders).toEqual([{ name: basename(notes), path: notes, access: "read" }]);
    // The same folder for the other list moves it there.
    expect((await (await post("/api/agents/assistant/folders", { path: notes, access: "write", name: "Notes" })).json()).folders).toEqual([{ name: "Notes", path: notes }]);
    expect(hub.approvals.list().length).toBe(cards);
    expect(hub.audit.list({ limit: 5, action: "agent.folder.add" })[0]).toMatchObject({ actor: "user", target: "assistant" });

    // What no agent opens stays closed for the form too, and says why in the reader's language.
    const wide = await post("/api/agents/assistant/folders", { path: "~", access: "read" });
    expect(wide.status).toBe(400);
    expect((await wide.json()).error).toContain("too wide");
    expect((await post("/api/agents/assistant/folders", { path: hub.config.dataDir, access: "read" })).status).toBe(400);
    expect((await post("/api/agents/assistant/folders", { path: notes, access: "all" })).status).toBe(400);
    expect((await post("/api/agents/nobody/folders", { path: notes, access: "read" })).status).toBe(404);

    expect((await post("/api/agents/assistant/folders/remove", { name: "nope" })).status).toBe(404);
    const gone = await post("/api/agents/assistant/folders/remove", { name: "Notes" });
    expect((await gone.json()).folders).toEqual([]);
    expect(hub.agents.get("assistant")?.folders).toBeUndefined();
  });
});
