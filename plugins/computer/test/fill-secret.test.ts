// computer_fill_secret against the testkit's stand-in for a Mac's desktop app (version 3) and a stand-in for the hub's
// vault: a login the person keeps for an app is typed into it, and its value shows nowhere an agent or a log reads.

import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { totpCode } from "../server/secrets.ts";
import { open, rig, type Rig } from "./rig.ts";

const REF = "vault://login-com.apple.mail";
const PASSWORD = "hunter2-Zq9!x";
const USERNAME = "anna@example.com";
const TOTP = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

async function inMail(o: Parameters<typeof rig>[0] = { version: 3 }) {
  const r = await rig(o);
  r.vault.set("login-com.apple.mail", { fields: { username: USERNAME, password: PASSWORD, totp: TOTP }, apps: ["com.apple.Mail"] });
  await open(r);
  await r.tool("snapshot");
  r.fake.acts.length = 0;
  r.hubCalls.length = 0;
  return r;
}
const fill = (r: Rig, more: Record<string, unknown> = {}) => r.tool("fill_secret", { vaultRef: REF, ...more });
const element = (r: Rig, ref: string) => r.fake.apps.get("com.apple.mail")!.tree.elements.find((e) => e.ref === ref)!;

describe("a one-time code", () => {
  it("is computed as the browser's is (RFC 6238)", () => {
    expect(totpCode("otpauth://totp/x?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&digits=8", 59_000)).toBe("94287082");
    expect(totpCode(TOTP, 1111111109_000)).toBe("081804");
  });
});

describe("computer_fill_secret", () => {
  it("is a tool that changes nothing outside, with the item and where to type it", async () => {
    const r = await rig({ version: 3 });
    expect(r.specs.get("fill_secret")).toMatchObject({ effect: "local-write", source: true });
    expect(r.specs.get("fill_secret").inputSchema.required).toEqual(["vaultRef"]);
    expect(r.specs.get("fill_secret").inputSchema.properties.field.enum).toEqual(["password", "username", "totp"]);
    expect(r.specs.get("fill_secret").approvalSummary).toBeUndefined();
  });

  it("types the password into the password field and says so without the value", async () => {
    const r = await inMail();
    expect(await fill(r, { ref: "e5" })).toBe('Typed the password from vault://login-com.apple.mail into [e5] password field "Password" in Mail on MacBook (the value is not shown).');
    expect(r.fake.secrets).toEqual([{ app: "com.apple.mail", ref: "e5", field: "password", text: PASSWORD }]);
    // The vault is asked for this app, and decides.
    expect(r.vaultGets).toEqual([{ ref: REF, opts: { app: "com.apple.mail", reason: "computer_fill_secret in Mail on MacBook" } }]);
    expect(r.hubCalls.filter((c) => c.method === "secret.type")).toEqual([expect.objectContaining({ machine: "local", sessionId: "s1", agentId: "clerk", params: { app: "com.apple.mail", ref: "e5", text: PASSWORD, field: "password" } })]);
  });

  it("types the username into a plain field, or into the field that has the keyboard", async () => {
    const r = await inMail();
    expect(await fill(r, { ref: "e2", field: "username" })).toBe('Typed the username from vault://login-com.apple.mail into [e2] text field "To" in Mail on MacBook (the value is not shown).');
    element(r, "e5").focused = true;
    expect(await fill(r)).toBe("Typed the password from vault://login-com.apple.mail into the field that has the keyboard in Mail on MacBook (the value is not shown).");
    expect(r.fake.secrets.map((s) => [s.field, s.ref, s.text])).toEqual([["username", "e2", USERNAME], ["password", undefined, PASSWORD]]);
  });

  it("leaves the value nowhere but the one call that types it (Review Focus 1)", async () => {
    const r = await inMail();
    // Someone watches: the live view hears of every step.
    r.view.onMessage({ type: "watch", on: true, id: "v1" });
    const said: string[] = [];
    said.push(await fill(r, { ref: "e5" }));
    // The Mac's own words may repeat what it was given: they are cut before the model reads them.
    r.fake.fail("secret.type", `refused: could not set AXValue to ${PASSWORD}`);
    const failed = await fill(r, { ref: "e5" });
    expect(failed).toBe("Could not set AXValue to •••.");
    said.push(failed);
    r.fake.fail("secret.type", `socket closed while sending {"text":"${PASSWORD}"}`);
    said.push(await fill(r, { ref: "e5" }));
    r.fake.fail("secret.type");
    said.push(await fill(r, { ref: "e2", field: "username" }), await fill(r, { ref: "e2", field: "totp" }));
    said.push(await r.tool("snapshot"), await r.tool("text"), await r.tool("journal", { action: "list" }));
    await new Promise((res) => setTimeout(res, 200));
    const code = r.fake.secrets.find((s) => s.field === "totp")!.text;
    expect(code).toMatch(/^\d{6}$/);

    const everything = JSON.stringify({ said, emitted: r.emitted.filter((e) => e.channel !== "frame"), told: r.told, logged: r.logged, acts: r.fake.acts, storage: [...r.storage], notified: r.notified, delivered: [...r.files.values()].map(String) });
    for (const secret of [PASSWORD, TOTP, code]) expect(everything).not.toContain(secret);
    // The live view's line of what the agent does names the step, never a character of it.
    expect(r.emitted.some((e) => e.channel === "activity" && e.payload.busy === "fill_secret")).toBe(true);
    // The journal on disk keeps demonstrations only.
    const kept = existsSync(r.journal.dir) ? readdirSync(r.journal.dir).map((f) => readFileSync(join(r.journal.dir, f), "utf8")).join("\n") : "";
    expect(kept).not.toContain(PASSWORD);
    // What the hub is asked to pass on: the value is in secret.type's `text` and in nothing else.
    for (const c of r.hubCalls) {
      const { text, ...rest } = c.method === "secret.type" ? c.params : { text: undefined, ...c.params };
      expect(JSON.stringify({ ...c, params: rest }), c.method).not.toContain(PASSWORD);
      if (c.method !== "secret.type") expect(text).toBeUndefined();
    }
    expect(r.hubCalls.filter((c) => c.method === "secret.type").map((c) => Object.keys(c.params).sort())).toEqual([["app", "field", "ref", "text"], ["app", "field", "ref", "text"], ["app", "field", "ref", "text"], ["app", "field", "ref", "text"], ["app", "field", "ref", "text"]]);
  });

  it("says what the vault refused and how the person can allow it, and types nothing", async () => {
    const r = await inMail();
    r.vault.set("login-example.com", { fields: { username: "a", password: PASSWORD }, apps: [] });
    const no = await fill(r, { vaultRef: "vault://login-example.com", ref: "e5" });
    expect(no).toMatch(/^The vault refused: Access to vault:\/\/login-example\.com denied: app com\.apple\.mail is not allowed for this item\./);
    expect(no).toContain('hub_secret_app {vault: "vault://login-example.com", app: "com.apple.mail", machine: "local"}');
    expect(no).toContain('hub_secret_request {login: {app: "com.apple.mail", machine: "local"}}');
    expect(no).toContain("computer_ask_person");
    expect(await fill(r, { vaultRef: "vault://nothing", ref: "e5" })).toMatch(/^The vault refused: No vault item vault:\/\/nothing\./);
    expect(r.fake.secrets).toEqual([]);
    expect(r.fake.calls).not.toContain("secret.type");
  });

  it("types a password only into a password field and anything else only into a plain one, before the vault is asked", async () => {
    const r = await inMail();
    expect(await fill(r, { ref: "e2" })).toBe('[e2] text field "To" is no password field: a password is typed only into one, so that it cannot be read back. Nothing was typed.');
    expect(await fill(r, { ref: "e5", field: "username" })).toBe('[e5] password field "Password" is a password field: a username goes into a plain text field. Nothing was typed.');
    expect(await fill(r, { ref: "e1", field: "totp" })).toBe('[e1] button "Send" is no text field: a one-time code goes into a plain text field. Nothing was typed.');
    // A text area or a search field keeps or shows too much: only a text field or a combo box.
    expect(await fill(r, { ref: "e3", field: "username" })).toBe('[e3] text area "Message" is no text field: a username goes into a plain text field. Nothing was typed.');
    expect(await fill(r, { ref: "e99" })).toContain("No control e99 in your last computer_snapshot of Mail");
    expect(await fill(r, { field: "pin" })).toBe("field must be password, username or totp.");
    expect(await r.tool("fill_secret", { ref: "e5" })).toBe("vaultRef is required.");
    expect(r.vaultGets).toEqual([]);
    // The Mac checks again, for the field that has the keyboard too.
    element(r, "e2").focused = true;
    expect(await fill(r)).toBe("A password is typed only into a password field.");
    r.vault.get("login-com.apple.mail")!.fields = { username: USERNAME, password: PASSWORD };
    expect(await fill(r, { ref: "e2", field: "totp" })).toBe("Item vault://login-com.apple.mail has no TOTP secret.");
    // The Mac's own word for the field that has the keyboard, when it is a text area.
    element(r, "e2").focused = false;
    element(r, "e3").focused = true;
    expect(await fill(r, { field: "username" })).toBe("A username is typed only into a text field that is no password field.");
    // Nothing longer than the Mac's app types.
    r.vault.get("login-com.apple.mail")!.fields.password = "x".repeat(1025);
    expect(await fill(r, { ref: "e5" })).toBe("The password of vault://login-com.apple.mail is longer than 1024 characters: nothing that long is typed on a Mac. Nothing was typed.");
    expect(r.fake.secrets).toEqual([]);
    expect(r.fake.calls.filter((c) => c === "secret.type")).toHaveLength(2);
  });

  it("types nothing into a browser, an editor or a terminal, opened or not", async () => {
    const r = await rig({ version: 3 });
    r.vault.set("login-com.apple.Safari", { fields: { password: PASSWORD }, apps: ["com.apple.Safari"] });
    await open(r, "Safari");
    await r.tool("snapshot");
    expect(await fill(r, { vaultRef: "vault://login-com.apple.Safari", ref: "e3" })).toContain("Agents only look at Safari");
    r.fake.open.add("browsers");
    expect(await open(r, "Safari")).not.toContain("Look only");
    await r.tool("snapshot");
    const no = await fill(r, { vaultRef: "vault://login-com.apple.Safari", ref: "e3" });
    expect(no).toContain("Nothing from the vault is typed into Safari");
    expect(no).toContain("browser_fill_secret");
    expect(r.vaultGets).toEqual([]);
    expect(r.fake.calls).not.toContain("secret.type");
  });

  it("says in words that an older app on the Mac must be updated, and asks neither it nor the vault", async () => {
    const r = await inMail({ version: 2 });
    expect(await fill(r, { ref: "e5" })).toBe("Update the Piomio app on MacBook: the one there cannot type from the vault yet. Until then the person signs in there themselves: ask them in the chat.");
    expect(r.vaultGets).toEqual([]);
    expect(r.fake.calls).not.toContain("secret.type");
  });

  it("cuts a one-time code from what the session's tools return for two minutes", async () => {
    const r = await inMail();
    let late = 0;
    r.engine.now = () => Date.now() + late;
    expect(await fill(r, { ref: "e2", field: "totp" })).toBe('Typed the one-time code from vault://login-com.apple.mail into [e2] text field "To" in Mail on MacBook (the value is not shown).');
    const code = r.fake.secrets[0].text;
    expect(code).toBe(totpCode(TOTP, r.engine.now()));
    // The plain field shows it, and so does the window's text.
    expect(element(r, "e2").value).toBe(code);
    r.fake.apps.get("com.apple.mail")!.text = `Code: ${code}`;
    r.fake.apps.get("com.apple.mail")!.focused = code;
    const snap = await r.tool("snapshot");
    expect(snap).toContain('[e2] text field "To" = "••••••"');
    expect(snap).not.toContain(code);
    const text = await r.tool("text");
    expect(text).toContain("Code: ••••••");
    expect(text).not.toContain(code);
    expect(await r.tool("wait", { text: code })).not.toContain(code);
    // Another agent's session has typed no code: nothing is cut for it.
    await open(r, "Notes", { session: "s2", agent: "scout" });
    r.fake.apps.get("com.apple.Notes")!.text = `Code: ${code}`;
    expect(await r.tool("text", {}, { session: "s2", agent: "scout" })).toContain(`Code: ${code}`);
    // Two minutes on the code is worth nothing.
    late = 2 * 60_000 + 1000;
    expect(await r.tool("text")).toContain(`Code: ${code}`);
  });

  it("types as keys while the agent has the whole screen, into the field that has the keyboard of its app in front", async () => {
    const r = await inMail();
    await r.tool("screen", { reason: "the sign-in sheet takes no text in the background" });
    expect(await fill(r, { ref: "e5" })).toBe("While you have the whole screen a secret goes into the field that has the keyboard: click the field in the picture first (computer_click x, y), then call computer_fill_secret without ref.");
    element(r, "e5").focused = true;
    expect(await fill(r)).toBe("Mail is not in front.");
    r.fake.front = "com.apple.mail";
    expect(await fill(r)).toBe("Typed the password from vault://login-com.apple.mail into the field that has the keyboard in Mail on MacBook's screen (the value is not shown).");
    expect(r.fake.secrets).toEqual([{ app: "com.apple.mail", field: "password", text: PASSWORD, screen: true }]);
    // Nothing went the screen's own way.
    expect(r.fake.acts.filter((a) => a.method === "screen.act")).toEqual([]);
  });

  it("waits while the person is in the app, and types once they are done", async () => {
    const r = await inMail({ version: 3, wait: 10 });
    let late = 0;
    r.engine.now = () => Date.now() + late;
    // The Mac says the person is typing there; a moment later they are done (and the three seconds of standing back pass).
    r.fake.fail("secret.type", "person: the person is using Mail");
    setTimeout(() => {
      r.fake.fail("secret.type");
      late = 4_000;
    }, 300);
    expect(await fill(r, { ref: "e5" })).toContain("Typed the password");
    // Asked for once, however long the step waited.
    expect(r.vaultGets).toHaveLength(1);
    expect(r.fake.secrets).toHaveLength(1);
  });
});

describe("a password field and every other way to type", () => {
  it("is refused by computer_type with the ways on", async () => {
    const r = await inMail();
    const no = await r.tool("type", { ref: "e5", text: "guess" });
    expect(no).toMatch(/^A password field is the person's to fill, and only the vault types into one\./);
    expect(no).toContain("computer_fill_secret {vaultRef}");
    expect(no).toContain('hub_secret_request {login: {app: "com.apple.mail", machine: "local"}}');
    expect(no).toContain("computer_ask_person {what}");
    expect(r.fake.acts).toEqual([]);
    // An older app on the Mac has none of them.
    const old = await inMail({ version: 2 });
    expect(await old.tool("type", { ref: "e5", text: "guess" })).toBe("A password field is the person's to fill: ask them to type it on the Mac.");
  });

  it("is refused with the whole screen too, for text and for a key that types a character", async () => {
    const r = await inMail();
    await r.tool("screen", { reason: "a canvas" });
    r.fake.acts.length = 0;
    r.fake.secureFocus = true;
    expect(await r.tool("type", { text: "guess" })).toMatch(/^A password field is the person's to fill, and only the vault types into one\./);
    expect(await r.tool("key", { keys: "a" })).toMatch(/^A password field is the person's to fill/);
    expect(await r.tool("key", { keys: "shift+a" })).toMatch(/^A password field is the person's to fill/);
    expect(await r.tool("key", { keys: "tab" })).toBe("Pressed tab in Mail on MacBook.");
    expect(await r.tool("key", { keys: "cmd+v" })).toBe("Pressed cmd+v in Mail on MacBook.");
    expect(r.fake.acts.map((a) => a.keys)).toEqual(["tab", "cmd+v"]);
  });
});
