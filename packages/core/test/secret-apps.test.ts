// Logins for a Mac's apps (spec 2026-11-30 computer-use-access, B): asked for on a card for one app of one Mac, kept
// for that app only, typed there by computer use and nowhere else; a login the person already keeps is let into an app
// by their yes on a card, each time. The Mac is the testkit's stand-in, the computer plugin a fixture of the same name.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Approval, SecretRequest, ToolResult } from "@piomio/shared";
import { fakeApp, freePort, startFakeComputer, type FakeComputer } from "@piomio/testkit";
import { Hub, loadConfig } from "../src/index.ts";
import { agentFromMarkdown } from "../src/agents.ts";

const fixtures = join(import.meta.dirname, "fixtures");
const PASSWORD = "hunter2-Correct-Horse-9";
const SITE_PASSWORD = "site-Pass-word-77!";

async function until<T>(fn: () => T | undefined | false, what: string, timeoutMs = 15_000): Promise<T> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const v = fn();
    if (v) return v as T;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`timed out waiting for ${what}`);
}

describe("logins for a Mac's apps", () => {
  let hub: Hub;
  let mac: FakeComputer;
  let machine = "";
  let conv = "";
  let session = "";

  const text = (r: ToolResult) => r.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
  const call = (tool: string, input: unknown) => hub.gateway.call(session, tool, input);
  /** The next secret card, as the web UI gets it. */
  const nextRequest = () =>
    new Promise<SecretRequest>((resolve) => {
      const off = hub.bus.on("secret.request", (r: SecretRequest) => {
        if (r.status !== "pending") return;
        off?.();
        resolve(r);
      });
    });
  /** The next approval card, answered by the person. */
  const answer = (decision: "approve" | "deny", remember = false) =>
    new Promise<Approval>((resolve) => {
      const off = hub.bus.on("approval.created", (a: Approval) => {
        off?.();
        setTimeout(() => resolve(hub.approvals.resolve(a.id, decision, { via: "web", remember })), 10);
      });
    });
  /** Everything a person or a log reader could see: the chat, the audit log, the requests. */
  const everything = () =>
    JSON.stringify([hub.store.listMessages(conv, { limit: 500 }), hub.audit.list({ limit: 1000 }), hub.approvals.list(), hub.db.prepare("select * from secret_requests").all()]);
  const fill = async (vaultRef: string, app?: string) => {
    const r = await call("computer_fill_secret", { vaultRef, ...(app === undefined ? {} : { app }) });
    return { text: text(r), isError: !!r.isError };
  };

  beforeAll(async () => {
    mac = await startFakeComputer({
      version: 3,
      apps: [
        fakeApp("com.spotify.client", "Spotify"),
        fakeApp("com.tinyspeck.slackmacgap", "Slack"),
        fakeApp("com.apple.Terminal", "Terminal", [], { closed: "terminal", kind: "terminals" }),
        fakeApp("com.google.Chrome", "Google Chrome", [], { readOnly: true, kind: "browsers" }),
        fakeApp("com.microsoft.VSCode", "Code", [], { readOnly: true, kind: "editors" }),
        fakeApp("com.apple.systempreferences", "System Settings", [], { readOnly: true, kind: "settings" }),
        fakeApp("com.anthropic.claudefordesktop", "Claude", [], { closed: "agent", kind: "assistants" }),
        fakeApp("com.apple.keychainaccess", "Keychain Access", [], { closed: "secrets" }),
        // What a Mac's app from before the switches says of a browser: looked at only, no kind.
        fakeApp("org.mozilla.firefox", "Firefox", [], { readOnly: true }),
      ],
    });
    const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    const config = loadConfig(
      { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC", ...mac.env },
      { dataDir: mkdtempSync(join(tmpdir(), "owl-secret-apps-")), builtinPluginsDirs: [join(fixtures, "plugins"), join(fixtures, "app-login-plugins")], builtinAgentsDir: join(fixtures, "agents") },
    );
    hub = new Hub(config);
    await hub.start();
    hub.vault.init("secret-apps-test-passphrase");
    hub.settings.update({ language: "en", approvalInlineWaitSec: 5 });
    hub.saveAgent(agentFromMarkdown("desk", "---\nname: Desk\ndescription: Front desk\nbrains: [fake@local]\ninitiative: 1\n---\nYou are Desk.", "user"), "user");
    conv = hub.store.agentConversation("desk").id;
    session = hub.store.createSession({ conversationId: conv, agentId: "desk", brainRef: "fake@local", background: false }).row.id;
    machine = hub.machines.localName();
    await until(() => hub.tools.get("computer_fill_secret"), "the stand-in computer plugin");
    // Auto mode is on and its reviewer would allow anything: the cards below are the person's all the same.
    hub.auto.useReviewer(() => async () => "ALLOW");
  }, 60_000);

  afterAll(async () => {
    await hub?.stop();
    await mac?.close();
  }, 30_000);

  it("asks for an app's login on a card, keeps it for that app and computer use only, and says how it is typed", async () => {
    const card = nextRequest();
    // The agent names the app loosely; its id and name come from the Mac.
    const asked = call("hub_secret_request", { title: "Spotify account", login: { app: "spotify", machine, username: "lena@example.com" } });
    const req = await card;
    expect(req).toMatchObject({ vaultId: "login-com.spotify.client", login: { app: { id: "com.spotify.client", name: "Spotify" }, username: "lena@example.com" }, status: "pending" });
    expect(req.login).not.toHaveProperty("domain");
    hub.secrets.fulfil(req.id, { username: "lena@example.com", password: PASSWORD }, "user");
    const said = text(await asked);
    expect(said).toContain("Saved as vault://login-com.spotify.client");
    expect(said).toContain("computer_fill_secret");
    expect(said).toContain("Spotify (com.spotify.client)");
    expect(said).not.toContain(PASSWORD);

    const meta = hub.vault.getMeta("login-com.spotify.client")!;
    expect(meta).toMatchObject({ type: "login", name: "Spotify account", hints: { username: "lena@example.com" } });
    expect(meta.scope).toMatchObject({ apps: ["com.spotify.client"], plugins: ["computer"], domains: [] });

    // Typed into that app (its id in any case), and into no other; the browser never reads it.
    expect(await fill("vault://login-com.spotify.client", "com.spotify.client")).toEqual({ text: "typed password+username", isError: false });
    expect((await fill("vault://login-com.spotify.client", "COM.Spotify.Client")).isError).toBe(false);
    const other = await fill("vault://login-com.spotify.client", "com.tinyspeck.slackmacgap");
    expect(other.isError).toBe(true);
    expect(other.text).toContain("not for the app com.tinyspeck.slackmacgap");
    expect(() => hub.vault.access("vault://login-com.spotify.client", { actor: "plugin:browser", pluginId: "browser", domain: "spotify.com" })).toThrow(/plugin browser/);

    const row = hub.audit.list({ action: "vault.upsert", limit: 5 }).find((e) => e.target === "login-com.spotify.client")!;
    expect(row).toMatchObject({ actor: "user", data: { via: "chat", app: "com.spotify.client", replaced: false } });
    expect(everything()).not.toContain(PASSWORD);
  });

  it("refuses an app that Mac does not have, a closed one, and each of the five kinds, open or not: nobody is asked", async () => {
    const requests = () => (hub.db.prepare("select count(*) as n from secret_requests").get() as { n: number }).n;
    const before = requests();
    const refused = async (app: string, why: RegExp) => {
      const r = await call("hub_secret_request", { title: "Login", login: { app, machine } });
      expect(r.isError, app).toBe(true);
      expect(text(r), app).toMatch(why);
      expect(text(r), app).toContain("Nobody was asked");
    };
    await refused("com.example.absent", /has no app "com\.example\.absent"/);
    await refused("Keychain Access", /closed to agents \(secrets\)/);
    await refused("com.apple.Terminal", /closed to agents|behind a switch \(terminals\)/);
    await refused("Google Chrome", /behind a switch \(browsers\)/);
    await refused("com.microsoft.VSCode", /behind a switch \(editors\)/);
    await refused("System Settings", /behind a switch \(settings\)/);
    await refused("Claude", /closed to agents|behind a switch \(assistants\)/);
    await refused("Firefox", /only look at/);
    // The person opened terminals and browsers on that Mac: agents work there now, logins still stay out.
    mac.open.add("terminals");
    mac.open.add("browsers");
    try {
      await refused("com.apple.Terminal", /behind a switch \(terminals\)/);
      await refused("com.google.Chrome", /behind a switch \(browsers\)/);
    } finally {
      mac.open.clear();
    }
    // Both a site and an app, an app without its Mac, a Mac that is not there.
    const both = await call("hub_secret_request", { title: "Login", login: { domain: "spotify.com", app: "Spotify", machine } });
    expect(text(both)).toContain("not both");
    const noMac = await call("hub_secret_request", { title: "Login", login: { app: "Spotify" } });
    expect(text(noMac)).toContain("Pass machine");
    const wrongMac = await call("hub_secret_request", { title: "Login", login: { app: "Spotify", machine: "no-such-mac" } });
    expect(wrongMac.isError).toBe(true);
    expect(text(wrongMac)).toContain("Could not ask that Mac");
    expect(requests()).toBe(before);
    expect(hub.secrets.pending(conv)).toEqual([]);
  });

  it("a site's login still works as before, and typing it into an app needs the person's yes", async () => {
    const card = nextRequest();
    const asked = call("hub_secret_request", { title: "Slack", login: { domain: "https://www.slack.com/signin", username: "lena" } });
    const req = await card;
    expect(req).toMatchObject({ vaultId: "login-slack.com", login: { domain: "slack.com", username: "lena" } });
    expect(req.login).not.toHaveProperty("app");
    hub.secrets.fulfil(req.id, { password: SITE_PASSWORD }, "user");
    expect(text(await asked)).toContain("browser_fill_secret types its username and password on slack.com");
    expect(hub.vault.getMeta("login-slack.com")!.scope).toMatchObject({ domains: ["slack.com"], apps: [], plugins: ["browser"] });
    // Kept for the site: no app gets it, whatever the plugin asks with.
    const no = await fill("vault://login-slack.com", "com.tinyspeck.slackmacgap");
    expect(no.isError).toBe(true);
    expect(no.text).toMatch(/plugin computer|not for the app/);
  });

  it("hub_secret_app: a card that names the item and the app; a no changes nothing", async () => {
    const no = answer("deny");
    const [r, card] = await Promise.all([call("hub_secret_app", { vault: "vault://login-slack.com", app: "com.tinyspeck.slackmacgap", machine }), no]);
    expect(card).toMatchObject({ tool: "hub_secret_app", summary: `Allow typing «Slack» into com.tinyspeck.slackmacgap on ${machine}?`, effect: "external" });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("declined");
    expect(hub.vault.getMeta("login-slack.com")!.scope).toMatchObject({ apps: [], plugins: ["browser"] });
    // Without what it needs it asks nobody.
    const before = hub.approvals.list().length;
    const missing = await call("hub_secret_app", { vault: "login-slack.com", app: "Slack" });
    expect(text(missing)).toMatch(/machine is required/);
    expect(hub.approvals.list().length).toBe(before);
  });

  it("hub_secret_app: after the yes the login is typed into that app too, by the browser on its site as before, and nothing shows the value", async () => {
    const yes = answer("approve", true);
    const [r, card] = await Promise.all([call("hub_secret_app", { vault: "login-slack.com", app: "Slack", machine }), yes]);
    expect(card.summary).toBe(`Allow typing «Slack» into Slack on ${machine}?`);
    expect(r.isError).toBeFalsy();
    expect(text(r)).toContain("computer_fill_secret now types vault://login-slack.com into Slack (com.tinyspeck.slackmacgap)");
    expect(text(r)).not.toContain(SITE_PASSWORD);
    expect(hub.vault.getMeta("login-slack.com")!.scope).toMatchObject({ domains: ["slack.com"], apps: ["com.tinyspeck.slackmacgap"], plugins: ["browser", "computer"] });
    expect(await fill("login-slack.com", "com.tinyspeck.slackmacgap")).toEqual({ text: "typed password+username", isError: false });
    expect((await fill("login-slack.com", "com.spotify.client")).isError).toBe(true);
    expect(hub.vault.access("login-slack.com", { actor: "plugin:browser", pluginId: "browser", domain: "app.slack.com" })).toMatchObject({ username: "lena" });
    expect(() => hub.vault.access("login-slack.com", { actor: "plugin:browser", pluginId: "browser", domain: "evil.example" })).toThrow();
    expect(hub.audit.list({ action: "vault.scope", limit: 5 })[0]).toMatchObject({ actor: "user", target: "login-slack.com", data: { via: "chat", app: "com.tinyspeck.slackmacgap" } });
    // "Always" on that card made no rule: the next app is asked about again, and auto mode's reviewer is never the one who answers.
    expect(hub.rules.list().filter((x) => x.decision === "allow")).toEqual([]);
    const again = answer("deny");
    const [second] = await Promise.all([call("hub_secret_app", { vault: "login-slack.com", app: "Spotify", machine }), again]);
    expect(text(second)).toContain("declined");
    expect(hub.vault.getMeta("login-slack.com")!.scope.apps).toEqual(["com.tinyspeck.slackmacgap"]);
    expect(hub.audit.list({ action: "auto.decision", limit: 50 }).filter((e) => e.target === "hub_secret_app")).toEqual([]);
    expect(everything()).not.toContain(SITE_PASSWORD);
  });

  it("hub_secret_app refuses what is not a login, an item that is not there, and the apps no login goes into", async () => {
    hub.vault.upsert({ id: "github_token", type: "secret", name: "GitHub token", fields: { value: "ghp_notALoginAtAll0123456789abcdef0123" } });
    const refused = async (input: { vault: string; app: string }, why: RegExp) => {
      const yes = answer("approve");
      const [r] = await Promise.all([call("hub_secret_app", { ...input, machine }), yes]);
      expect(r.isError, JSON.stringify(input)).toBe(true);
      expect(text(r), JSON.stringify(input)).toMatch(why);
    };
    const scope = () => JSON.stringify([hub.vault.getMeta("login-slack.com")!.scope, hub.vault.getMeta("github_token")!.scope]);
    const before = scope();
    await refused({ vault: "github_token", app: "Slack" }, /not a login/);
    await refused({ vault: "no_such_item", app: "Slack" }, /holds no item no_such_item/);
    await refused({ vault: "login-slack.com", app: "com.example.absent" }, /has no app/);
    await refused({ vault: "login-slack.com", app: "Keychain Access" }, /closed to agents/);
    await refused({ vault: "login-slack.com", app: "Terminal" }, /closed to agents|behind a switch/);
    await refused({ vault: "login-slack.com", app: "Google Chrome" }, /behind a switch \(browsers\)/);
    await refused({ vault: "login-slack.com", app: "Code" }, /behind a switch \(editors\)/);
    await refused({ vault: "login-slack.com", app: "System Settings" }, /behind a switch \(settings\)/);
    await refused({ vault: "login-slack.com", app: "Claude" }, /closed to agents|behind a switch/);
    // A name two apps share would leave the card unable to say which gets the login: the bundle id is asked for.
    mac.apps.set("com.example.slack-helper", fakeApp("com.example.slack-helper", "Slack"));
    await refused({ vault: "login-slack.com", app: "Slack" }, /has 2 apps named "Slack" \(com\.tinyspeck\.slackmacgap, com\.example\.slack-helper\): pass the bundle id/);
    mac.apps.delete("com.example.slack-helper");
    expect(scope()).toBe(before);
    // Called past the gateway, with no yes at all, it changes nothing either.
    const ctx = { conversationId: conv, agentId: "desk", sessionId: session, callId: "c", machineId: "local", workspace: tmpdir(), tainted: false, background: false };
    for (const extra of [{}, { reviewed: true }, { approved: true, reviewed: true }]) {
      const r = await hub.tools.get("hub_secret_app")!.invoke({ vault: "login-slack.com", app: "Spotify", machine }, { ...ctx, ...extra });
      expect(r.isError).toBe(true);
      expect(text(r)).toContain("only the person's yes");
    }
    expect(scope()).toBe(before);
  });

  it("saving an app's login under an item kept for a site adds the app; the site and the browser stay", async () => {
    const card = nextRequest();
    const asked = call("hub_secret_request", { title: "Slack again", vault: "login-slack.com", login: { app: "com.spotify.client", machine } });
    const req = await card;
    expect(req.exists).toBe(true);
    hub.secrets.fulfil(req.id, { username: "lena", password: SITE_PASSWORD }, "user");
    await asked;
    expect(hub.vault.getMeta("login-slack.com")!).toMatchObject({ name: "Slack", scope: { domains: ["slack.com"], apps: ["com.tinyspeck.slackmacgap", "com.spotify.client"], plugins: ["browser", "computer"] } });
    // And the other way: an app's login saved for a site gains the site and the browser, keeps the app.
    const site = nextRequest();
    const second = call("hub_secret_request", { title: "Spotify on the web", vault: "login-com.spotify.client", login: { domain: "spotify.com" } });
    const r2 = await site;
    hub.secrets.fulfil(r2.id, { username: "lena@example.com", password: PASSWORD }, "user");
    await second;
    expect(hub.vault.getMeta("login-com.spotify.client")!.scope).toMatchObject({ domains: ["spotify.com"], apps: ["com.spotify.client"], plugins: ["computer", "browser"] });
    // Something that is not a login is not turned into one.
    const bad = nextRequest();
    const third = call("hub_secret_request", { title: "Token", vault: "github_token", login: { app: "Spotify", machine } });
    const r3 = await bad;
    expect(() => hub.secrets.fulfil(r3.id, { username: "x", password: "y-long-enough" }, "user")).toThrow(/not a login/);
    hub.secrets.cancel(r3.id, "user");
    await third;
    expect(hub.vault.getMeta("github_token")!.type).toBe("secret");
    expect(everything()).not.toContain(PASSWORD);
    expect(everything()).not.toContain(SITE_PASSWORD);
  });

  it("the intake itself takes a site or an app, never both and never neither", () => {
    expect(() => hub.secrets.create({ vaultId: "x1", title: "X", login: { domain: "x.com", app: { id: "com.x.app", name: "X" } } })).toThrow(/one of the two/);
    expect(() => hub.secrets.create({ vaultId: "x1", title: "X", login: {} })).toThrow(/domain/);
    expect(() => hub.secrets.create({ vaultId: "x1", title: "X", login: { app: { id: "not an id", name: "X" } } })).toThrow(/app's id/);
    expect(() => hub.secrets.storeLogin({ vaultId: "x1", title: "X", username: "u", password: "password-1", actor: "user" })).toThrow(/domain/);
    expect(() => hub.secrets.storeLogin({ vaultId: "x1", title: "X", app: "bad id", username: "u", password: "password-1", actor: "user" })).toThrow(/app's id/);
    expect(hub.vault.getMeta("x1")).toBeUndefined();
  });
});
