// Skills the person taught by showing (teach mode): hub_skill_save asks on its own card and saves only on the tap
// (the skill's folder, its files, a rule per pre-approved click), replaces update one, hub_skill_delete forgets one,
// and a background run of a taught skill may click and type while its consequential clicks need a pre-approval.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { freePort } from "@piomio/testkit";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Rule, ToolResult } from "@piomio/shared";
import { parseFrontmatter } from "@piomio/shared";
import { Hub, loadConfig } from "../src/index.ts";
import { agentFromMarkdown } from "../src/agents.ts";
import { allowRule, appRule, boundSkillNote, labelCondition, parseSkillSave, skillSaveSummary } from "../src/taught-skills.ts";
import { conditionMatches, decide } from "../src/policy/engine.ts";

const fixtures = join(import.meta.dirname, "fixtures");

async function until<T>(fn: () => T | undefined | false, what: string, timeoutMs = 10_000): Promise<T> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const v = fn();
    if (v) return v as T;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`timed out waiting for ${what}`);
}

const textOf = (r: ToolResult) => r.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");

const WATER = {
  name: "order-water",
  description: "Orders drinking water on 5vodi.kz",
  instructions: "## Goal\nOrder two 19 l bottles.\n\n## Steps\n1. Click link «Каталог».\n2. Click button «Вода 19 л».",
  files: ["downloads/teach-1.md", "downloads/teach-1.json", "downloads/crop-1.jpg", "downloads/other/teach-1.md"],
  sites: ["https://www.5vodi.kz/catalog"],
  allow: [
    { site: "5vodi.kz", label: "Оформить заказ", maxAmount: 3000, currency: "kzt" },
    { site: "www.5vodi.kz", label: "Оплатить 2 400 ₸" },
  ],
};

/** A skill the person showed in Mail on their Mac (computer_teach). */
const MAIL = {
  name: "mail-report",
  description: "Sends the weekly report from Mail",
  instructions: "## Goal\nSend the weekly report.\n\n## Steps\n1. computer_app Mail.\n2. Press button «Send» (computer_submit).",
  apps: [{ id: "com.apple.mail", name: "Mail", version: "16.0" }],
  machine: "local",
  allow: [{ app: "Mail", label: "Send" }],
};

describe("taught skills: what a pre-approval becomes", () => {
  it("a label with numbers is a pattern where they may change; one without is exact", () => {
    expect(labelCondition("Оформить заказ")).toEqual({ field: "label", op: "eq", value: "Оформить заказ" });
    expect(labelCondition("Оплатить 2 400,50 ₸")).toEqual({ field: "label", op: "glob", value: "Оплатить * ₸" });
    expect(labelCondition("Pay $1,234.00 now (2 items)")).toEqual({ field: "label", op: "glob", value: "Pay $* now (* items)" });
    expect(allowRule("order-water", { site: "5vodi.kz", label: "Оформить заказ", maxAmount: 3000, currency: "KZT" })).toEqual({
      tool: "browser_submit",
      conditions: [
        { field: "url", op: "domain", value: "5vodi.kz" },
        { field: "label", op: "eq", value: "Оформить заказ" },
        { field: "amount", op: "max", value: 3000 },
        { field: "currency", op: "eq", value: "KZT" },
      ],
      decision: "allow",
      note: "skill:order-water",
      createdVia: "skill",
    });
  });

  it("a request approved ahead of time is a rule for browser_request_send: the method, and an address that starts exactly as approved", () => {
    const s = parseSkillSave({ ...WATER, allow: [{ request: "post api.5vodi.kz/v1/orders*", maxAmount: 3000, currency: "kzt" }] });
    expect(s.allow).toEqual([{ site: "api.5vodi.kz", request: { method: "POST", address: "https://api.5vodi.kz/v1/orders*" }, maxAmount: 3000, currency: "KZT" }]);
    expect(s.sites).toContain("api.5vodi.kz");
    const rule = allowRule("order-water", s.allow[0]) as Rule;
    expect(rule).toMatchObject({ tool: "browser_request_send", decision: "allow", note: "skill:order-water", createdVia: "skill" });
    const matches = (input: Record<string, unknown>) => rule.conditions.every((c) => conditionMatches(c, input));
    const order = { method: "POST", url: "https://api.5vodi.kz/v1/orders", amount: 2400, currency: "KZT" };
    expect(matches(order)).toBe(true);
    expect(matches({ ...order, url: "https://api.5vodi.kz/v1/orders/42/confirm" })).toBe(true);
    // Another method, more money, no amount at all, another path, and the approved address smuggled into another one.
    expect(matches({ ...order, method: "DELETE" })).toBe(false);
    expect(matches({ ...order, amount: 3001 })).toBe(false);
    expect(matches({ method: "POST", url: order.url })).toBe(false);
    expect(matches({ ...order, url: "https://api.5vodi.kz/v1/account" })).toBe(false);
    expect(matches({ ...order, url: "https://api.5vodi.kz/v1/account?next=https://api.5vodi.kz/v1/orders" })).toBe(false);
    expect(matches({ ...order, url: "https://evil.example/https://api.5vodi.kz/v1/orders" })).toBe(false);
    expect(matches({ ...order, url: "http://api.5vodi.kz/v1/orders" })).toBe(false);

    const plain = (x: string) => x.replace(/\s/g, " ");
    expect(plain(skillSaveSummary(s, "en"))).toContain("Without asking: request POST api.5vodi.kz/v1/orders*, up to");
    expect(plain(skillSaveSummary(s, "ru"))).toContain("Без вопросов: запрос POST api.5vodi.kz/v1/orders*, до");
    expect(() => parseSkillSave({ ...WATER, allow: [{ request: "GET https://5vodi.kz/api" }] })).toThrow(/POST, PUT, PATCH or DELETE/);
    expect(() => parseSkillSave({ ...WATER, allow: [{ request: "POST https://*.kz/api" }] })).toThrow(/host and a path/);
    expect(() => parseSkillSave({ ...WATER, allow: [{ request: "POST https://5vodi.kz/api?x=1" }] })).toThrow(/without a query/);
    expect(() => parseSkillSave({ ...WATER, allow: [{ site: "5vodi.kz", label: "Buy", request: "POST https://5vodi.kz/api" }] })).toThrow(/not both/);
  });

  it("a call of another tool is approved ahead of time within limits on its input, and never without them", () => {
    const base = { name: "weekly-report", description: "Mails the weekly report", instructions: "Steps." };
    const allow = (a: unknown) => parseSkillSave({ ...base, allow: [a] }).allow[0];
    const mail = allow({ tool: "gmail_send_message", where: { to: "*@kolesa.kz", subject: "Weekly report", amount: { max: 3000 }, link: { domain: "https://www.kolesa.kz/x" } } });
    expect(mail).toEqual({
      tool: "gmail_send_message",
      where: [
        { field: "to", op: "glob", value: "*@kolesa.kz" },
        { field: "subject", op: "eq", value: "Weekly report" },
        { field: "amount", op: "max", value: 3000 },
        { field: "link", op: "domain", value: "kolesa.kz" },
      ],
    });
    const rule = { ...allowRule("weekly-report", mail), id: "r1", createdAt: "" } as Rule;
    expect(rule).toMatchObject({ tool: "gmail_send_message", decision: "allow", note: "skill:weekly-report", createdVia: "skill" });
    const ok = { to: ["anna@kolesa.kz", "ivan@kolesa.kz"], subject: "Weekly report", amount: 2400, link: "https://kolesa.kz/r/7" };
    const passes = (input: unknown) => rule.conditions.every((c) => conditionMatches(c, input));
    expect(passes(ok)).toBe(true);
    // Every recipient has to be within the limit, and every condition has to hold.
    expect(passes({ ...ok, to: ["anna@kolesa.kz", "eve@evil.example"] })).toBe(false);
    expect(passes({ ...ok, to: "anna@kolesa.kz.evil.example" })).toBe(false);
    expect(passes({ ...ok, subject: "Weekly report and more" })).toBe(false);
    expect(passes({ ...ok, amount: 3001 })).toBe(false);
    expect(passes({ ...ok, link: "https://kolesa.kz.evil.example/" })).toBe(false);
    expect(passes({ subject: "Weekly report", amount: 1, link: "https://kolesa.kz" })).toBe(false);
    expect(allow({ tool: "linear_save_issue", where: { team: "ENG", priority: 2, "issue.draft": true } }).where).toEqual([
      { field: "team", op: "eq", value: "ENG" },
      { field: "priority", op: "eq", value: "2" },
      { field: "issue.draft", op: "eq", value: "true" },
    ]);
    // A tool's pre-approval names no site of the skill.
    expect(parseSkillSave({ ...base, allow: [{ tool: "gmail_send_message", where: { to: "a@kolesa.kz" } }] }).sites).toEqual([]);

    expect(() => allow({ tool: "gmail_send_message" })).toThrow(/allow\.where is required with allow\.tool/);
    expect(() => allow({ tool: "gmail_send_message", where: {} })).toThrow(/allow\.where is required/);
    expect(() => allow({ tool: "gmail_send_message", where: { to: "**" } })).toThrow(/"\*" alone allows anything/);
    expect(() => allow({ tool: "gmail_send_message", where: { "to[0]": "a@b.kz" } })).toThrow(/is not a field of the tool's input/);
    expect(() => allow({ tool: "gmail_send_message", where: { to: ["a@b.kz"] } })).toThrow(/a value, a pattern with \*/);
    expect(() => allow({ tool: "gmail_send_message", where: { to: { regex: ".*" } } })).toThrow(/a value, a pattern with \*/);
    expect(() => allow({ tool: "gmail send", where: { to: "a@b.kz" } })).toThrow(/is not a tool's name/);
    expect(() => allow({ tool: "gmail_send_message", site: "kolesa.kz", where: { to: "a@b.kz" } })).toThrow(/not several/);
    expect(() => allow({ tool: "pay", where: { to: "shop" }, maxAmount: 10 })).toThrow(/amount limit goes in where/);

    const card = (locale: "en" | "ru") => skillSaveSummary({ ...base, allow: [mail], script: "x" }, locale);
    expect(card("en")).toContain("Without asking: gmail_send_message when to = *@kolesa.kz, subject = Weekly report, amount ≤ 3000, link: kolesa.kz");
    expect(card("ru")).toContain("Без вопросов: gmail_send_message, когда to = *@kolesa.kz, subject = Weekly report, amount ≤ 3000, link: kolesa.kz");
  });

  it("the card says the skill and each click it may do without asking, in the reader's language", () => {
    const s = parseSkillSave(WATER);
    expect(s.sites).toEqual(["5vodi.kz"]);
    expect(s.allow.map((a) => a.site)).toEqual(["5vodi.kz", "5vodi.kz"]);
    const plain = (x: string) => x.replace(/\s/g, " ");
    expect(plain(skillSaveSummary(s, "en"))).toBe(
      "Save the skill «order-water»: Orders drinking water on 5vodi.kz · Without asking: «Оформить заказ» on 5vodi.kz, up to ₸3,000 · Without asking: «Оплатить … ₸» on 5vodi.kz",
    );
    expect(plain(skillSaveSummary({ ...s, replaces: "order-water" }, "ru"))).toBe(
      "Обновить навык «order-water»: Orders drinking water on 5vodi.kz · Без вопросов: «Оформить заказ» на 5vodi.kz, до 3 000 ₸ · Без вопросов: «Оплатить … ₸» на 5vodi.kz",
    );
  });

  it("a skill taught in an app names its apps and its Mac; a pre-approved press there is a rule with the app's id and the computer's", () => {
    const s = parseSkillSave({ ...MAIL, machine: " MacBook " });
    expect(s.apps).toEqual([{ id: "com.apple.mail", name: "Mail", version: "16.0" }]);
    expect(s.machine).toBe("MacBook");
    // The app is named by its name or its id; the rule holds the id.
    expect(s.allow).toEqual([{ app: "com.apple.mail", label: "Send" }]);
    expect(parseSkillSave({ ...MAIL, allow: [{ app: "COM.APPLE.MAIL", label: "Pay 2 400 ₸", maxAmount: 3000, currency: "kzt" }] }).allow).toEqual([{ app: "com.apple.mail", label: "Pay 2 400 ₸", maxAmount: 3000, currency: "KZT" }]);
    expect(s.sites).toEqual([]);
    expect(parseSkillSave(WATER)).toMatchObject({ apps: [] });
    expect(parseSkillSave(WATER).machine).toBeUndefined();

    expect(() => parseSkillSave({ ...MAIL, allow: [{ app: "Notes", label: "Send" }] })).toThrow(/allow\.app: "Notes" is not one of apps: Mail \(com\.apple\.mail\)/);
    expect(() => parseSkillSave({ ...MAIL, apps: undefined, machine: undefined })).toThrow(/allow\.app: "Mail" is not one of apps: none were given/);
    expect(() => parseSkillSave({ ...MAIL, machine: undefined })).toThrow(/machine is required with apps/);
    expect(() => parseSkillSave({ ...MAIL, machine: "" })).toThrow(/machine is required with apps/);
    expect(() => parseSkillSave({ ...WATER, machine: "MacBook" })).toThrow(/machine goes with apps/);
    expect(() => parseSkillSave({ ...MAIL, apps: [{ name: "Mail" }] })).toThrow(/apps: each one is \{id, name\}/);
    expect(() => parseSkillSave({ ...MAIL, apps: Array.from({ length: 11 }, (_, n) => ({ id: `com.x.a${n}`, name: `A${n}` })) })).toThrow(/apps: at most 10/);
    expect(() => parseSkillSave({ ...MAIL, allow: [{ app: "Mail", site: "5vodi.kz", label: "Send" }] })).toThrow(/not several/);
    expect(() => parseSkillSave({ ...MAIL, allow: [{ app: "Mail" }] })).toThrow(/allow\.label is required/);

    expect(allowRule("mail-report", s.allow[0], "mach_1")).toEqual({
      tool: "computer_submit",
      conditions: [
        { field: "app", op: "eq", value: "com.apple.mail" },
        { field: "label", op: "eq", value: "Send" },
        { field: "machine", op: "eq", value: "mach_1" },
      ],
      decision: "allow",
      note: "skill:mail-report",
      createdVia: "skill",
    });
    expect(allowRule("mail-report", { app: "com.apple.mail", label: "Pay 2 400 ₸", maxAmount: 3000, currency: "KZT" }, "mach_1").conditions).toEqual([
      { field: "app", op: "eq", value: "com.apple.mail" },
      { field: "label", op: "glob", value: "Pay * ₸" },
      { field: "machine", op: "eq", value: "mach_1" },
      { field: "amount", op: "max", value: 3000 },
      { field: "currency", op: "eq", value: "KZT" },
    ]);
    expect(appRule("mail-report", s.apps[0], "mach_1")).toEqual({
      tool: "computer_app",
      conditions: [
        { field: "app", op: "eq", value: "com.apple.mail" },
        { field: "machine", op: "eq", value: "mach_1" },
      ],
      decision: "allow",
      note: "skill:mail-report",
      createdVia: "skill",
    });

    expect(skillSaveSummary(s, "en", ["MacBook"])).toBe("Save the skill «mail-report»: Sends the weekly report from Mail · works in Mail on MacBook · Without asking: «Send» in Mail on MacBook");
    expect(skillSaveSummary({ ...s, replaces: "mail-report" }, "ru", ["MacBook", "Mac mini"])).toBe(
      "Обновить навык «mail-report»: Sends the weekly report from Mail · работает в Mail на MacBook, Mac mini · Без вопросов: «Send» в Mail на MacBook, Mac mini",
    );
    // Without the computers' names (the tool's own check of its input), the card says the machine as it was given.
    expect(skillSaveSummary(s, "en")).toContain("works in Mail on MacBook");
  });

  it("the rule covers the exact call only: an app or a computer named loosely asks the person, and nothing fails", () => {
    const s = parseSkillSave(MAIL);
    const rules = [{ ...allowRule("mail-report", s.allow[0], "mach_1"), id: "r1", createdAt: "" }] as Rule[];
    const send = { app: "com.apple.mail", machine: "mach_1", label: "Send", description: "Send the weekly report" };
    // In the chat, and in a background run that follows the skill.
    for (const run of [{ background: false }, { background: true, skillRun: true, skill: "mail-report" }]) {
      const submit = (input: Record<string, unknown>) =>
        decide({ tool: { name: "computer_submit", effect: "external" } as any, input, agentId: "desk", tainted: false, initiative: 1, profile: "default", ...run }, rules, () => false).decision;
      expect(submit(send)).toBe("allow");
      expect(submit({ ...send, app: "Mail" })).toBe("ask");
      expect(submit({ ...send, machine: "MacBook" })).toBe("ask");
      expect(submit({ ...send, machine: undefined })).toBe("ask");
      expect(submit({ ...send, label: "Send All" })).toBe("ask");
      expect(submit({ ...send, machine: "mach_2" })).toBe("ask");
    }
  });

  it("a skill that belongs to computers says where it works and the calls its card covers there, as the rules hold them", () => {
    const computers = [{ id: "local", name: "MacBook", online: true }, { id: "mach_2", name: "Mac mini", online: false }];
    const computer = (id: string) => computers.find((c) => c.id === id);
    const rule = (r: Omit<Rule, "id" | "createdAt">, n: number): Rule => ({ ...r, id: `r${n}`, createdAt: "" });
    const rules = [
      rule(allowRule("mail-report", { app: "com.apple.mail", label: "Pay 2 400 ₸", maxAmount: 3000, currency: "KZT" }, "local"), 1),
      rule(allowRule("mail-report", { app: "com.apple.mail", label: "Send" }, "mach_2"), 2),
      rule(allowRule("mail-report", { app: "com.apple.mail", label: "Send" }, "local"), 3),
      rule(appRule("mail-report", { id: "com.apple.mail" }, "mach_2"), 4),
      rule(appRule("mail-report", { id: "com.apple.mail" }, "local"), 5),
      // Not the skill's: another skill's, the person's own "always", a click on a site.
      rule(appRule("other", { id: "com.apple.Notes" }, "local"), 6),
      rule({ tool: "computer_app", conditions: [{ field: "app", op: "eq", value: "com.apple.Safari" }], decision: "allow", createdVia: "approval" }, 7),
      rule(allowRule("mail-report", { site: "5vodi.kz", label: "Buy" }), 8),
    ];
    expect(boundSkillNote("mail-report", [], computer, rules)).toBe("");
    expect(boundSkillNote("mail-report", ["local", "mach_2", "mach_3"], computer, rules)).toBe(
      [
        "",
        "",
        "---",
        'This skill works only on MacBook (machine "local"), Mac mini (machine "mach_2", offline now), machine "mach_3" (no longer paired with the hub). In a task that follows it, computer_app takes no other computer.',
        "These calls run there without a card. Pass app and machine exactly so, or the person is asked:",
        '- computer_app {app: "com.apple.mail", machine: "local"}',
        '- computer_submit {app: "com.apple.mail", machine: "local", label: "Pay * ₸"} (* is the number shown; amount up to 3000 KZT)',
        '- computer_submit {app: "com.apple.mail", machine: "local", label: "Send"}',
        '- computer_app {app: "com.apple.mail", machine: "mach_2"}',
        '- computer_submit {app: "com.apple.mail", machine: "mach_2", label: "Send"}',
      ].join("\n"),
    );
    expect(boundSkillNote("mail-report", ["local"], computer, [])).toMatch(/works only on MacBook \(machine "local"\)\. .*\nNone of its calls is pre-approved: computer_app and computer_submit ask the person on a card\.$/);
  });

  it("refuses what is not a skill", () => {
    expect(() => parseSkillSave({ ...WATER, name: "Order Water" })).toThrow(/lowercase/);
    expect(() => parseSkillSave({ ...WATER, description: "x".repeat(301) })).toThrow(/description is too long/);
    expect(() => parseSkillSave({ ...WATER, instructions: "" })).toThrow(/instructions is required/);
    expect(() => parseSkillSave({ ...WATER, files: Array.from({ length: 21 }, (_, i) => `f${i}`) })).toThrow(/at most 20/);
    expect(() => parseSkillSave({ ...WATER, allow: [{ site: "*", label: "Buy" }] })).toThrow(/not a site/);
    expect(() => parseSkillSave({ ...WATER, allow: [{ site: "shop.test", label: "Buy", maxAmount: -1 }] })).toThrow(/positive number/);
  });
});

describe("taught skills on the hub", () => {
  let hub: Hub;
  let dataDir = "";
  let session = "";
  let workspace = "";

  const save = (input: unknown) => hub.gateway.call(session, "hub_skill_save", input);
  const card = () => until(() => hub.approvals.list(["pending"]).find((a) => a.tool === "hub_skill_save"), "the skill's card");
  const skillDir = (name: string) => join(dataDir, "skills", name);
  const skillRules = () => hub.rules.list().filter((r) => r.createdVia === "skill");

  beforeAll(async () => {
    const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    dataDir = mkdtempSync(join(tmpdir(), "owl-taught-"));
    const config = loadConfig(
      { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" },
      { dataDir, builtinPluginsDirs: [join(fixtures, "plugins")], builtinAgentsDir: join(fixtures, "agents") },
    );
    hub = new Hub(config);
    await hub.start();
    hub.settings.update({ language: "en" });
    // The person showed the task to Desk, not the default agent.
    hub.saveAgent(agentFromMarkdown("desk", "---\nname: Desk\ndescription: Front desk\nbrains: [fake@local]\ninitiative: 1\n---\nYou are Desk.", "user"), "user");
    const conv = hub.store.agentConversation("desk").id;
    const { row } = hub.store.createSession({ conversationId: conv, agentId: "desk", brainRef: "fake@local", background: false });
    session = row.id;
    workspace = hub.runner.workspacePath(row);
    mkdirSync(join(workspace, "downloads", "other"), { recursive: true });
    writeFileSync(join(workspace, "downloads", "teach-1.md"), "# Recording\n1) clicked link «Каталог»");
    writeFileSync(join(workspace, "downloads", "teach-1.json"), "{}");
    writeFileSync(join(workspace, "downloads", "crop-1.jpg"), "jpg");
    writeFileSync(join(workspace, "downloads", "other", "teach-1.md"), "# Another");
    // A plugin's skill and the person's own (not taught) one: their names are not taken over.
    const pluginSkills = join(dataDir, "plugin-skills");
    mkdirSync(join(pluginSkills, "teach-by-demo"), { recursive: true });
    writeFileSync(join(pluginSkills, "teach-by-demo", "SKILL.md"), "---\nname: teach-by-demo\ndescription: How to learn\ntaught: true\n---\nx");
    mkdirSync(skillDir("my-notes"), { recursive: true });
    writeFileSync(join(skillDir("my-notes"), "SKILL.md"), "---\nname: my-notes\ndescription: Mine\n---\nx");
    hub.skills.setRoots([...hub.skills.roots, { source: "browser", skillsDir: pluginSkills }]);
  });

  afterAll(async () => {
    await hub?.stop();
  });

  it("every agent the person shows a task to can save it; the rest of the hub's tools stay with the default agent", () => {
    const names = hub.gateway.listFor(hub.store.getSession(session)!).map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["hub_skill_save", "hub_skill_delete"]));
    expect(names).not.toContain("hub_settings_update");
    // A plugin's skill saying taught does not make it one.
    expect(hub.skills.get("teach-by-demo")?.taught).toBe(false);
  });

  it("nothing is saved without the person's yes on the card", async () => {
    const asked = save(WATER);
    const a = await card();
    expect(a.summary).toMatch(/^Save the skill «order-water»: Orders drinking water on 5vodi\.kz · Without asking: «Оформить заказ» on 5vodi\.kz, up to/);
    hub.approvals.resolve(a.id, "deny", { via: "web" });
    const r = await asked;
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/declined: nothing was saved/);
    expect(existsSync(skillDir("order-water"))).toBe(false);
    expect(skillRules()).toHaveLength(0);
  });

  it("on yes: the folder with SKILL.md and the files, a rule per pre-approved click, its sites known", async () => {
    const asked = save(WATER);
    // "Always allow this" on the card is a single yes here: the next skill would otherwise be saved without the person.
    hub.approvals.resolve((await card()).id, "approve", { via: "web", remember: true });
    const r = await asked;
    expect(textOf(r)).toMatch(/^Saved the skill "order-water"/);
    // It is Desk's: the agent who learned it, not the whole team.
    expect(textOf(r)).toContain("It is yours: only you have it");
    expect(hub.skills.holders!.get("order-water")).toEqual(["desk"]);
    expect(hub.rules.list().some((x) => x.tool === "hub_skill_save")).toBe(false);
    expect(readdirSync(skillDir("order-water")).sort()).toEqual(["SKILL.md", "crop-1.jpg", "teach-1-2.md", "teach-1.json", "teach-1.md"]);
    expect(readFileSync(join(skillDir("order-water"), "teach-1-2.md"), "utf8")).toBe("# Another");
    const { data, body } = parseFrontmatter(readFileSync(join(skillDir("order-water"), "SKILL.md"), "utf8"));
    expect(data).toMatchObject({ name: "order-water", description: "Orders drinking water on 5vodi.kz", taught: true, sites: ["5vodi.kz"], agent: "desk" });
    expect(data.created).toBe(data.updated);
    expect(body.trim()).toBe(WATER.instructions);
    expect(hub.skills.get("order-water")).toMatchObject({ taught: true, sites: ["5vodi.kz"], source: "user" });

    const rules = skillRules();
    expect(rules).toHaveLength(2);
    expect(rules.every((x) => x.note === "skill:order-water" && x.tool === "browser_submit" && x.decision === "allow")).toBe(true);
    expect(rules.map((x) => x.conditions[1])).toEqual(expect.arrayContaining([{ field: "label", op: "glob", value: "Оплатить * ₸" }]));
    expect(hub.rules.isKnownTarget("5vodi.kz") && hub.rules.isKnownTarget("www.5vodi.kz")).toBe(true);
    expect(hub.approvals.list(["executed"]).some((a) => a.tool === "hub_skill_save")).toBe(true);
  });

  it("refuses the name of another skill, a taught one without replaces, and files outside the workspace", async () => {
    expect(textOf(await save({ ...WATER, files: [] }))).toMatch(/exists already: to update it, pass replaces "order-water"/);
    expect(textOf(await save({ ...WATER, name: "teach-by-demo", files: [] }))).toMatch(/skill of the browser plugin: pick another name/);
    expect(textOf(await save({ ...WATER, name: "my-notes", files: [] }))).toMatch(/not taught by showing: pick another name/);
    expect(textOf(await save({ ...WATER, name: "water-2", replaces: "my-notes", files: [] }))).toMatch(/no taught skill "my-notes" to replace/);
    expect(textOf(await save({ ...WATER, name: "water-2", files: ["../../../../etc/hosts"] }))).toMatch(/outside your workspace|no such file/);
    expect(textOf(await save({ ...WATER, name: "water-2", files: ["downloads/missing.md"] }))).toMatch(/no such file in your workspace/);
    expect(hub.approvals.list(["pending"])).toHaveLength(0);
  });

  it("replaces updates a taught skill: the old folder and pre-approvals give way to the new ones", async () => {
    const before = parseFrontmatter(readFileSync(join(skillDir("order-water"), "SKILL.md"), "utf8")).data;
    await new Promise((r) => setTimeout(r, 5));
    const asked = save({ ...WATER, description: "Orders water, now from the new menu", files: ["downloads/teach-1.md"], allow: [{ site: "5vodi.kz", label: "Заказать", maxAmount: 5000, currency: "KZT" }], replaces: "order-water" });
    const a = await card();
    expect(a.summary).toMatch(/^Update the skill «order-water»: Orders water, now from the new menu · Without asking: «Заказать» on 5vodi\.kz, up to/);
    hub.skills.holders!.set("order-water", ["desk", "assistant"]);
    hub.approvals.resolve(a.id, "approve", { via: "web" });
    expect(textOf(await asked)).toMatch(/^Saved the skill "order-water".*Who has it stays the same\./);
    expect(hub.skills.holders!.get("order-water")).toEqual(["desk", "assistant"]);
    expect(readdirSync(skillDir("order-water")).sort()).toEqual(["SKILL.md", "teach-1.md"]);
    const after = parseFrontmatter(readFileSync(join(skillDir("order-water"), "SKILL.md"), "utf8")).data;
    expect(after.created).toBe(before.created);
    expect(after.updated).not.toBe(before.updated);
    expect(skillRules().map((r) => r.conditions[1])).toEqual([{ field: "label", op: "eq", value: "Заказать" }]);
  });

  it("a card answered later still saves: the hub carries it out on the tap", async () => {
    hub.settings.update({ approvalInlineWaitSec: 0.2 });
    try {
      const r = await save({ ...WATER, name: "order-later", files: [], allow: [] });
      expect(textOf(r)).toMatch(/card waits for the person's tap/);
      expect(existsSync(skillDir("order-later"))).toBe(false);
      hub.approvals.resolve((await card()).id, "approve", { via: "web" });
      await until(() => hub.skills.get("order-later")?.taught, "the skill saved on the late tap");
    } finally {
      hub.settings.update({ approvalInlineWaitSec: 45 });
    }
  });

  it("a background run of a taught skill clicks and types; its consequential click runs only within what was pre-approved", async () => {
    let clicked = 0;
    let submitted = 0;
    const tool = (name: string, effect: "local-write" | "external", fn: () => void) =>
      hub.tools.register({ name, description: name, effect, inputSchema: { type: "object" }, owner: "browser" }, async () => {
        fn();
        return { content: [{ type: "text", text: "ok" }] };
      });
    tool("browser_click", "local-write", () => clicked++);
    tool("browser_submit", "external", () => submitted++);
    hub.settings.update({ approvalInlineWaitSec: 0.2 });
    try {
      const run = (skill?: string) => {
        const task = hub.store.createTask({ agentId: "desk", title: "Water", goal: "Order water", background: true, createdBy: "trigger", status: "running", ...(skill ? { skill } : {}) });
        return hub.store.createSession({ conversationId: task.conversationId, taskId: task.id, agentId: "desk", brainRef: "fake@local", background: true }).row.id;
      };
      const plain = run();
      expect((await hub.gateway.call(plain, "browser_click", { ref: "e1" })).isError).toBe(true);
      const taught = run("order-water");
      expect(hub.store.getTask(hub.store.getSession(taught)!.taskId!)!.skill).toBe("order-water");
      expect((await hub.gateway.call(taught, "browser_click", { ref: "e1" })).isError).toBeFalsy();
      expect(clicked).toBe(1);
      const order = { ref: "e9", label: "Заказать", url: "https://5vodi.kz/cart", amount: 4800, currency: "KZT", description: "Order 2 bottles" };
      expect((await hub.gateway.call(taught, "browser_submit", order)).isError).toBeFalsy();
      expect(submitted).toBe(1);
      const more = await hub.gateway.call(taught, "browser_submit", { ...order, amount: 5200 });
      expect(more._meta?.status).toBe("awaiting_approval");
      expect(submitted).toBe(1);
      // A skill that is not a taught one does not open the background up.
      const other = run("my-notes");
      expect((await hub.gateway.call(other, "browser_click", { ref: "e1" })).isError).toBe(true);
    } finally {
      hub.settings.update({ approvalInlineWaitSec: 45 });
      for (const a of hub.approvals.list(["pending"])) hub.approvals.resolve(a.id, "deny", { via: "web" });
      hub.tools.unregisterOwner("browser");
    }
    // The policy agrees: a rule from another skill or site does not count.
    const other = allowRule("other", { site: "shop.test", label: "Заказать" }) as any;
    const input = { label: "Заказать", url: "https://5vodi.kz/cart" };
    expect(decide({ tool: { name: "browser_submit", effect: "external" } as any, input, agentId: "desk", tainted: false, background: true, initiative: 1, profile: "default", skillRun: true }, [{ ...other, id: "r", createdAt: "" }], () => false).decision).toBe("ask");
  });

  describe("a skill taught in an app on a Mac", () => {
    const mailRules = () => hub.rules.list().filter((r) => r.note === "skill:mail-report" || r.note === "skill:mail-weekly");
    const shape = (rules: Rule[]) => rules.map((r) => `${r.tool} ${r.conditions.map((c) => `${c.field}=${c.value}`).join(" ")}`).sort();
    let here = "";
    let mac = "";

    it("saves its apps, belongs to the Mac it was taught on, and its app and presses there need no card", async () => {
      here = hub.here();
      mac = hub.computers()[0].name;
      expect(textOf(await save({ ...MAIL, machine: "no-such-mac" }))).toMatch(/^Nothing was saved and nobody was asked: no computer "no-such-mac"\. Computers: /);
      expect(hub.approvals.list(["pending"])).toHaveLength(0);

      const asked = save(MAIL);
      const a = await card();
      expect(a.summary).toBe(`Save the skill «mail-report»: Sends the weekly report from Mail · works in Mail on ${mac} · Without asking: «Send» in Mail on ${mac}`);
      expect(mailRules()).toHaveLength(0);
      hub.approvals.resolve(a.id, "approve", { via: "web" });
      expect(textOf(await asked)).toMatch(new RegExp(`^Saved the skill "mail-report".*It works only on ${mac} \\(machine "${here}"\\)`));

      const { data } = parseFrontmatter(readFileSync(join(skillDir("mail-report"), "SKILL.md"), "utf8"));
      expect(data).toMatchObject({ name: "mail-report", taught: true, apps: [{ id: "com.apple.mail", name: "Mail", version: "16.0" }] });
      expect(hub.skills.get("mail-report")?.apps).toEqual([{ id: "com.apple.mail", name: "Mail", version: "16.0" }]);
      expect(hub.skills.machines!.get("mail-report")).toEqual([here]);
      expect(mailRules().every((r) => r.createdVia === "skill" && r.decision === "allow")).toBe(true);
      expect(shape(mailRules())).toEqual([`computer_app app=com.apple.mail machine=${here}`, `computer_submit app=com.apple.mail label=Send machine=${here}`]);
      // A skill of before has no apps and no computer.
      expect(hub.skills.get("order-water")?.apps).toEqual([]);
      expect(hub.skills.machines!.get("order-water")).toEqual([]);

      const list = JSON.parse(textOf(await hub.gateway.call(session, "hub_skills_list", {})));
      expect(list.find((s: any) => s.name === "mail-report").computers).toEqual([mac]);
      expect("computers" in list.find((s: any) => s.name === "order-water")).toBe(false);
    });

    it("a press in an app is never pre-approved as a tool with loose limits", async () => {
      hub.tools.register({ name: "computer_submit", description: "press", effect: "external", inputSchema: { type: "object", properties: { app: {}, label: {}, machine: {} } }, owner: "computer" }, async () => ({ content: [] }));
      try {
        const r = await save({ ...MAIL, name: "mail-loose", allow: [{ tool: "computer_submit", where: { label: "Send" } }] });
        expect(textOf(r)).toMatch(/^Nothing was saved and nobody was asked: computer_submit is pre-approved through apps and machine/);
        expect(hub.approvals.list(["pending"])).toHaveLength(0);
      } finally {
        hub.tools.unregisterOwner("computer");
      }
    });

    it("an update keeps its computers and remakes the rules for each of them", async () => {
      // As after a transfer to a second Mac.
      hub.skills.machines!.set("mail-report", [here, "mach_mini"]);
      const asked = save({ ...MAIL, replaces: "mail-report", allow: [{ app: "com.apple.mail", label: "Send" }, { app: "Mail", label: "Archive" }] });
      const a = await card();
      expect(a.summary).toBe(
        `Update the skill «mail-report»: Sends the weekly report from Mail · works in Mail on ${mac}, mach_mini · Without asking: «Send» in Mail on ${mac}, mach_mini · Without asking: «Archive» in Mail on ${mac}, mach_mini`,
      );
      hub.approvals.resolve(a.id, "approve", { via: "web" });
      expect(textOf(await asked)).toMatch(/^Saved the skill "mail-report"/);
      expect(hub.skills.machines!.get("mail-report")).toEqual([here, "mach_mini"]);
      expect(shape(mailRules())).toEqual(
        [here, "mach_mini"].flatMap((m) => [`computer_app app=com.apple.mail machine=${m}`, `computer_submit app=com.apple.mail label=Archive machine=${m}`, `computer_submit app=com.apple.mail label=Send machine=${m}`]).sort(),
      );
    });

    it("an update names one of its computers and its apps again; under a new name the computers go with it", async () => {
      hub.skills.machines!.set("mail-report", ["mach_mini"]);
      expect(textOf(await save({ ...MAIL, replaces: "mail-report" }))).toMatch(/^Nothing was saved and nobody was asked: the skill "mail-report" works only on mach_mini/);
      const { apps: _apps, machine: _machine, allow: _allow, ...plain } = MAIL;
      expect(textOf(await save({ ...plain, replaces: "mail-report" }))).toMatch(/^Nothing was saved and nobody was asked: the skill "mail-report" works in Mail \(com\.apple\.mail\) on mach_mini: pass apps and machine again/);
      expect(hub.approvals.list(["pending"])).toHaveLength(0);

      hub.skills.machines!.set("mail-report", [here]);
      const asked = save({ ...MAIL, name: "mail-weekly", replaces: "mail-report" });
      hub.approvals.resolve((await card()).id, "approve", { via: "web" });
      expect(textOf(await asked)).toMatch(/^Saved the skill "mail-weekly"/);
      expect(hub.skills.machines!.all().has("mail-report")).toBe(false);
      expect(hub.skills.machines!.get("mail-weekly")).toEqual([here]);
      expect(shape(mailRules())).toEqual([`computer_app app=com.apple.mail machine=${here}`, `computer_submit app=com.apple.mail label=Send machine=${here}`]);
      expect(mailRules().every((r) => r.note === "skill:mail-weekly")).toBe(true);
    });

    it("deleting it clears its rules and its computers", async () => {
      expect(textOf(await hub.gateway.call(session, "hub_skill_delete", { name: "mail-weekly" }))).toMatch(/Deleted the skill "mail-weekly" and its 2 pre-approved/);
      expect(mailRules()).toHaveLength(0);
      expect(hub.skills.machines!.all().has("mail-weekly")).toBe(false);
    });
  });

  it("hub_skill_delete forgets a taught skill and its pre-approvals, and only taught ones", async () => {
    expect(textOf(await hub.gateway.call(session, "hub_skill_delete", { name: "my-notes" }))).toMatch(/only taught skills can be deleted/);
    expect(existsSync(skillDir("my-notes"))).toBe(true);
    const r = await hub.gateway.call(session, "hub_skill_delete", { name: "order-water" });
    expect(textOf(r)).toMatch(/Deleted the skill "order-water" and its 1 pre-approved click/);
    expect(existsSync(skillDir("order-water"))).toBe(false);
    expect(hub.skills.get("order-water")).toBeUndefined();
    expect(hub.skills.holders!.all().has("order-water")).toBe(false);
    expect(skillRules()).toHaveLength(0);
  });
});
