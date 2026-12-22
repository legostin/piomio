import { describe, expect, it } from "vitest";
import { globSpecificity, matchesAny, matchesGlob } from "./glob";
import { backoffDelay } from "./backoff";
import { applyCommand, filterCommands, sendsAtOnce, slashQuery } from "./commands";
import { groupParts, inputPreview, prettyJson } from "./parts";
import { parseMcpConfig } from "./mcp-config";
import { countdown, groupedCode, slugify } from "./format";
import { mergeClasses } from "./classes";
import { stickAfterScroll } from "./stick";
import { sectionForPath } from "../components/nav";
import { agentForPath, agentMenuActions, agentPath, companionOf, groupMenuActions, groupOrder, successorsOf, teamOrder } from "./team";
import { placeMenu } from "./menu";
import { AVATAR_COLORS, AVATAR_SHAPES, defaultAvatar, parseAvatar } from "@piomio/shared/avatar";

describe("glob", () => {
  it("matches * and ? case-insensitively", () => {
    expect(matchesGlob("browser_open", "browser_*")).toBe(true);
    expect(matchesGlob("Browser_Open", "browser_*")).toBe(true);
    expect(matchesGlob("browser.open", "browser.*")).toBe(true);
    expect(matchesGlob("browserXopen", "browser.*")).toBe(false);
    expect(matchesGlob("ab", "a?")).toBe(true);
    expect(matchesGlob("memory_search", "browser_*")).toBe(false);
  });
  it("accepts a string or a list", () => {
    expect(matchesAny("x_y", "x_*")).toBe(true);
    expect(matchesAny("x_y", ["a", "x_*"])).toBe(true);
    expect(matchesAny("x_y", undefined)).toBe(false);
  });
  it("ranks literal globs as more specific", () => {
    expect(globSpecificity("browser_open")).toBeGreaterThan(globSpecificity("browser_*"));
    expect(globSpecificity("*")).toBe(0);
  });
});

describe("backoffDelay", () => {
  it("grows exponentially and caps", () => {
    const fixed = { random: () => 1 };
    expect(backoffDelay(0, fixed)).toBe(500);
    expect(backoffDelay(1, fixed)).toBe(1000);
    expect(backoffDelay(3, fixed)).toBe(4000);
    expect(backoffDelay(50, fixed)).toBe(30_000);
  });
  it("applies jitter of at most 25%", () => {
    expect(backoffDelay(2, { random: () => 0 })).toBe(1500);
  });
});

describe("slash commands", () => {
  const cmds = [
    { name: "review", description: "Review a PR" },
    { name: "deploy", description: "Ship it" },
    { name: "digest", description: "Morning review of news" },
  ];
  it("detects a /word being typed", () => {
    expect(slashQuery("/rev")).toBe("rev");
    expect(slashQuery("/")).toBe("");
    expect(slashQuery("/review now")).toBeNull();
    expect(slashQuery("hello /x")).toBeNull();
  });
  it("puts prefix matches first, then substring/description matches", () => {
    expect(filterCommands(cmds, "d").map((c) => c.name)).toEqual(["deploy", "digest"]);
    expect(filterCommands(cmds, "review").map((c) => c.name)).toEqual(["review", "digest"]);
    expect(filterCommands(cmds, "").length).toBe(3);
  });
  it("lists the hub's commands first, in their own order; those without words are sent at once", () => {
    const all = [...cmds, { name: "task", description: "Start a task", source: "hub", args: "what to do" }, { name: "brain", description: "Choose the brain", source: "hub" }];
    expect(filterCommands(all, "").map((c) => c.name)).toEqual(["task", "brain", "deploy", "digest", "review"]);
    expect(sendsAtOnce(all[4])).toBe(true);
    expect(sendsAtOnce(all[3])).toBe(false);
    expect(sendsAtOnce(cmds[0])).toBe(false);
  });
  it("applies a command with a trailing space", () => {
    expect(applyCommand("review")).toBe("/review ");
    expect(applyCommand("/review")).toBe("/review ");
  });
});

describe("parts", () => {
  it("pairs tool calls with their results", () => {
    const items = groupParts([
      { type: "text", text: "a" },
      { type: "tool_call", id: "1", name: "x", input: {} },
      { type: "tool_result", id: "1", output: "ok" },
      { type: "tool_result", id: "2", output: "orphan" },
      { type: "error", message: "boom" },
    ]);
    expect(items.map((i) => i.kind)).toEqual(["part", "tool", "orphan_result", "part"]);
    const tool = items[1];
    expect(tool.kind === "tool" && tool.result?.output).toBe("ok");
    // A part knows its place in the message (the viewer's key for its pictures).
    expect(items[3].kind === "part" && items[3].index).toBe(4);
  });
  it("pretty-prints JSON values and JSON strings", () => {
    expect(prettyJson({ a: 1 })).toBe('{\n  "a": 1\n}');
    expect(prettyJson('{"a":1}')).toBe('{\n  "a": 1\n}');
    expect(prettyJson("plain")).toBe("plain");
  });
  it("previews inputs on one line", () => {
    expect(inputPreview({ url: "https://x", n: 2 })).toBe('url: "https://x", n: 2');
    expect(inputPreview("a\n  b")).toBe("a b");
    expect(inputPreview({ q: "x".repeat(200) }, 20)).toHaveLength(20);
  });
});

describe("parseMcpConfig", () => {
  it("accepts .mcp.json and bare maps", () => {
    expect(parseMcpConfig('{"mcpServers":{"a":{"command":"x"}}}').servers).toEqual({ a: { command: "x" } });
    expect(parseMcpConfig('{"a":{"url":"https://x"}}').servers).toEqual({ a: { url: "https://x" } });
    expect(parseMcpConfig("").servers).toEqual({});
  });
  it("rejects invalid JSON and plaintext secrets", () => {
    expect(parseMcpConfig("{").error).toMatch(/JSON/);
    expect(parseMcpConfig('{"a":{"command":"x","env":{"API_KEY":"sk-123"}}}').error).toMatch(/vault/);
    expect(parseMcpConfig('{"a":{"command":"x","env":{"API_KEY":"vault://k"}}}').servers).toBeTruthy();
    expect(parseMcpConfig('{"a":{}}').error).toMatch(/command/);
  });
});

describe("format", () => {
  it("slugifies names (with transliteration)", () => {
    // "Issledovatel'" (researcher) in Cyrillic, escaped to keep Cyrillic out of the source.
    expect(slugify("\u0418\u0441\u0441\u043b\u0435\u0434\u043e\u0432\u0430\u0442\u0435\u043b\u044c")).toBe("issledovatel");
    expect(slugify("\u0401\u0436")).toBe("ezh");
    expect(slugify("Code Reviewer!")).toBe("code-reviewer");
  });
  it("groups one-time codes and formats countdowns", () => {
    expect(groupedCode("ABCD2345")).toBe("ABCD-2345");
    expect(groupedCode("ABC")).toBe("ABC");
    expect(countdown(599.7)).toBe("9:59");
    expect(countdown(5)).toBe("0:05");
    expect(countdown(-3)).toBe("0:00");
  });
});

describe("mergeClasses", () => {
  const base = "w-full rounded-xl px-3 text-sm h-10 pr-8";
  it("replaces base utilities of the same group", () => {
    expect(mergeClasses(base, "h-8 w-auto rounded-lg")).toBe("px-3 text-sm pr-8 h-8 w-auto rounded-lg");
  });
  it("keeps the base when the override is a variant or another group", () => {
    expect(mergeClasses(base, "sm:w-40 font-mono")).toBe(`${base} sm:w-40 font-mono`);
    expect(mergeClasses(base, "min-w-0")).toBe(`${base} min-w-0`);
    expect(mergeClasses(base)).toBe(base);
  });
});

describe("settings panel sections", () => {
  it("maps former page URLs to panel sections", () => {
    expect(sectionForPath("/brains")).toBe("brains");
    expect(sectionForPath("/mcp-servers/")).toBe("mcp");
    expect(sectionForPath("/settings")).toBe("settings");
    expect(sectionForPath("/devices")).toBe("devices");
    // The integrations catalog became part of the Plugins one.
    expect(sectionForPath("/integrations")).toBe("plugins");
    // Notifications became the Inbox: its old URL still opens it.
    expect(sectionForPath("/inbox")).toBe("notifications");
    expect(sectionForPath("/notifications/")).toBe("notifications");
    expect(sectionForPath("/chat/abc")).toBeUndefined();
    expect(sectionForPath("/tasks/t1")).toBeUndefined();
  });
});

describe("team sidebar", () => {
  const member = (agentId: string, at?: string) => ({
    agentId,
    conversationId: `c_${agentId}`,
    lastActivityAt: at ?? "2026-01-01T00:00:00.000Z",
    lastMessage: at ? { role: "assistant" as const, text: "hi", createdAt: at } : undefined,
    running: false,
    unread: 0,
  });

  it("puts the default agent first, then whoever talked last, then the quiet ones by name", () => {
    const entries = [
      { agent: { id: "zed", name: "Zed" }, member: member("zed") },
      { agent: { id: "writer", name: "Writer" }, member: member("writer", "2026-10-26T09:00:00.000Z") },
      { agent: { id: "assistant", name: "Assistant" }, member: member("assistant", "2026-10-01T00:00:00.000Z") },
      { agent: { id: "coder", name: "Coder" }, member: member("coder", "2026-10-26T10:00:00.000Z") },
      { agent: { id: "anna", name: "Anna" } },
    ];
    expect(teamOrder(entries, "assistant").map((e) => e.agent.id)).toEqual(["assistant", "coder", "writer", "anna", "zed"]);
  });

  it("puts the pinned under the default agent in their order, and leaves the archived out", () => {
    const pinned = (agentId: string, at: string | undefined, place: number) => ({ ...member(agentId, at), pinned: place });
    const entries = [
      { agent: { id: "zed", name: "Zed" }, member: pinned("zed", undefined, 1) },
      { agent: { id: "writer", name: "Writer" }, member: member("writer", "2026-10-26T09:00:00.000Z") },
      { agent: { id: "assistant", name: "Assistant" }, member: pinned("assistant", "2026-10-01T00:00:00.000Z", 2) },
      { agent: { id: "coder", name: "Coder" }, member: pinned("coder", "2026-10-20T10:00:00.000Z", 0) },
      { agent: { id: "old", name: "Old", archived: true }, member: member("old", "2026-10-30T10:00:00.000Z") },
      { agent: { id: "anna", name: "Anna" } },
    ];
    // The default agent stays first even when pinned; a pin outranks a newer message.
    expect(teamOrder(entries, "assistant").map((e) => e.agent.id)).toEqual(["assistant", "coder", "zed", "writer", "anna"]);
  });

  it("keeps the always-on companion above the team, out of its order", () => {
    const entries = [
      { agent: { id: "assistant", name: "Assistant" }, member: member("assistant", "2026-10-01T00:00:00.000Z") },
      { agent: { id: "pio", name: "Pio", companion: true }, member: member("pio", "2026-10-30T10:00:00.000Z") },
      { agent: { id: "anna", name: "Anna" } },
    ];
    expect(teamOrder(entries, "assistant").map((e) => e.agent.id)).toEqual(["assistant", "anna"]);
    expect(companionOf(entries)?.agent.id).toBe("pio");
    expect(companionOf([{ agent: { id: "pio", name: "Pio", companion: true, archived: true } }])).toBeUndefined();
    expect(successorsOf("assistant", entries.map((e) => e.agent)).map((a) => a.id)).toEqual(["anna"]);
  });

  it("offers what fits the agent in its menu", () => {
    expect(agentMenuActions({ isDefault: false, unread: 0, hasMessages: true })).toEqual(["pin", "unread", "default", "link", "settings", "archive", "delete"]);
    expect(agentMenuActions({ isDefault: false, pinned: true, unread: 2, hasMessages: true })).toEqual(["unpin", "read", "default", "link", "settings", "archive", "delete"]);
    // An empty dialog has nothing to mark unread.
    expect(agentMenuActions({ isDefault: false, unread: 0, hasMessages: false })).toEqual(["pin", "default", "link", "settings", "archive", "delete"]);
    // The default agent is always on top and already the default.
    expect(agentMenuActions({ isDefault: true, pinned: true, unread: 0, hasMessages: true })).toEqual(["unpin", "unread", "link", "settings", "archive", "delete"]);
    expect(agentMenuActions({ isDefault: false, archived: true, unread: 0, hasMessages: true })).toEqual(["restore", "delete"]);
    // The companion comes and goes with its plugin: no pin, default, archive or delete.
    expect(agentMenuActions({ isDefault: false, companion: true, pinned: true, unread: 1, hasMessages: true })).toEqual(["unpin", "read", "settings"]);
  });

  it("offers what fits the group chat in its menu", () => {
    expect(groupMenuActions({ unread: 0, hasMessages: true })).toEqual(["pin", "unread", "link", "settings", "archive", "delete"]);
    expect(groupMenuActions({ unread: 3, hasMessages: true })).toEqual(["pin", "read", "link", "settings", "archive", "delete"]);
    expect(groupMenuActions({ unread: 0, hasMessages: false })).toEqual(["pin", "link", "settings", "archive", "delete"]);
    expect(groupMenuActions({ pinned: true, unread: 0, hasMessages: true })).toEqual(["unpin", "unread", "link", "settings", "archive", "delete"]);
    // In the archive it only comes back or goes for good.
    expect(groupMenuActions({ archived: true, pinned: true, unread: 0, hasMessages: true })).toEqual(["restore", "delete"]);
  });

  it("lists the pinned group chats first, in the order pinned, then the latest activity", () => {
    const g = (title: string, lastActivityAt: string, pinned?: number) => ({ title, lastActivityAt, ...(pinned !== undefined ? { pinned } : {}) });
    const list = [g("Quiet", "2026-11-01"), g("Second pin", "2026-12-09", 1), g("Busy", "2026-12-10"), g("First pin", "2026-10-01", 0), g("Also quiet", "2026-11-01")];
    expect(groupOrder(list).map((x) => x.title)).toEqual(["First pin", "Second pin", "Busy", "Also quiet", "Quiet"]);
    // A message in an unpinned chat moves it among the unpinned only: the pinned keep their places.
    const later = list.map((x) => (x.title === "Quiet" ? { ...x, lastActivityAt: "2026-12-12" } : x));
    expect(groupOrder(later).map((x) => x.title)).toEqual(["First pin", "Second pin", "Quiet", "Busy", "Also quiet"]);
    expect(groupOrder([]).length).toBe(0);
  });

  it("finds who can take the default agent's place: active agents other than it", () => {
    const agents = [
      { id: "assistant", name: "Assistant" },
      { id: "zed", name: "Zed" },
      { id: "old", name: "Old", archived: true },
      { id: "anna", name: "Anna" },
    ];
    expect(successorsOf("assistant", agents).map((a) => a.id)).toEqual(["anna", "zed"]);
    expect(successorsOf("assistant", agents, [{ ...member("zed"), pinned: 0 }]).map((a) => a.id)).toEqual(["zed", "anna"]);
    expect(successorsOf("assistant", [agents[0], agents[2]])).toEqual([]);
  });

  it("gives every agent a stable address, the default agent the root", () => {
    expect(agentPath("assistant", "assistant")).toBe("/");
    expect(agentPath("researcher", "assistant")).toBe("/agent/researcher");
    expect(agentForPath("/", "assistant")).toBe("assistant");
    expect(agentForPath("/agent/researcher", "assistant")).toBe("researcher");
    expect(agentForPath("/tasks/t1", "assistant")).toBeUndefined();
    expect(agentForPath("/chat/c1", "assistant")).toBeUndefined();
  });
});

describe("placeMenu", () => {
  const size = { width: 200, height: 240 };
  const viewport = { width: 1000, height: 800 };

  it("opens right and down from the pointer, flipping where it does not fit", () => {
    expect(placeMenu({ x: 100, y: 100 }, size, viewport)).toEqual({ left: 100, top: 100 });
    expect(placeMenu({ x: 950, y: 700 }, size, viewport)).toEqual({ left: 750, top: 460 });
  });

  it("opens under a button, right edges lined up, or over it near the bottom", () => {
    const box = { left: 220, top: 100, right: 248, bottom: 128 };
    expect(placeMenu({ box }, size, viewport)).toEqual({ left: 48, top: 132 });
    const low = { left: 220, top: 700, right: 248, bottom: 728 };
    expect(placeMenu({ box: low }, size, viewport)).toEqual({ left: 48, top: 456 });
  });

  it("stays inside a small window", () => {
    expect(placeMenu({ x: 5, y: 5 }, size, { width: 320, height: 200 })).toEqual({ left: 8, top: 8 });
    expect(placeMenu({ box: { left: 0, top: 0, right: 30, bottom: 30 } }, size, viewport)).toEqual({ left: 8, top: 34 });
  });
});

describe("agent avatars", () => {
  it("derives a stable avatar and validates picked ones", () => {
    expect(defaultAvatar("researcher")).toEqual(defaultAvatar("researcher"));
    expect(AVATAR_COLORS).toContain(defaultAvatar("x").color);
    expect(AVATAR_SHAPES).toContain(defaultAvatar("x").shape);
    expect(parseAvatar({ color: "pink", shape: "star" })).toEqual({ color: "pink", shape: "star" });
    expect(parseAvatar({ color: "pink", shape: "blob" })).toBeUndefined();
    expect(parseAvatar("pink")).toBeUndefined();
  });
});

describe("stickAfterScroll", () => {
  const view = (scrollTop: number, scrollHeight: number) => ({ scrollTop, scrollHeight, clientHeight: 600 });

  it("pins the view near the bottom", () => {
    expect(stickAfterScroll(false, 0, view(1350, 2000))).toBe(true);
  });

  it("stays pinned when content grew after the view was put at the bottom", () => {
    // Put at the bottom of 2000px (scrollTop 1400), then cards rendered: 3000px before the scroll event came.
    expect(stickAfterScroll(true, 1400, view(1400, 3000))).toBe(true);
  });

  it("unpins when the person scrolls up", () => {
    expect(stickAfterScroll(true, 1400, view(900, 2000))).toBe(false);
  });

  it("stays unpinned while reading further up", () => {
    expect(stickAfterScroll(false, 500, view(700, 3000))).toBe(false);
  });
});

describe("a task's status label", () => {
  it("a task waiting with a question awaits a reply; one waiting with none is the person's turn", async () => {
    const { taskStatus } = await import("./format");
    const { t } = await import("../i18n");
    expect(taskStatus("waiting_input", "Which color?").label).toBe(t("taskStatus.waitingInput"));
    expect(taskStatus("waiting_input").label).toBe(t("taskStatus.yourTurn"));
    expect(taskStatus("running").label).toBe(t("taskStatus.running"));
  });
});
