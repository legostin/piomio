// Learning from the person in an app of a Mac, against the testkit's stand-in for its desktop app: a demonstration
// from computer_teach or the live view's Teach to the journal and the agent's chat, and what the person does while an
// agent works as a hint on its next result.

import { describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import type { ComputerStep } from "@piomio/shared";
import { open, rig, type Rig } from "./rig.ts";

const teach = (r: Rig, more: Record<string, unknown> = {}, as?: Parameters<Rig["tool"]>[2]) => r.tool("teach", { app: "Mail", machine: "local", goal: "export the invoice", ...more }, as);
const shown = (at = Date.now()): ComputerStep[] => [
  { kind: "click", at, target: { role: "row", name: "Invoice 12" }, count: 2 },
  { kind: "menu", at: at + 10, path: ["File", "Export as PDF…"], keys: "cmd+shift+e" },
  { kind: "file", at: at + 20, panel: "save", name: "invoice-12.pdf" },
  { kind: "click", at: at + 30, target: { role: "button", name: "Send" }, count: 1 },
];
const calls = (r: Rig, method: string) => r.fake.calls.filter((c) => c === method).length;
const lessons = (r: Rig) => r.emitted.filter((e) => e.channel === "state").pop()?.payload.teach;
const settle = (ms = 150) => new Promise((res) => setTimeout(res, ms));

describe("the stand-in for the Mac's app", () => {
  it("knows nothing of teaching at version 1, and keeps a demonstration's states at 2", async () => {
    const old = await rig({ version: 1 });
    expect(old.fake.status.version).toBe(1);
    await expect(old.engine.call("local", "teach.begin", { app: "com.apple.mail", goal: "x" })).rejects.toThrow(/refused: no method teach\.begin/);
    await expect(old.engine.call("local", "record.take", { app: "com.apple.mail" })).rejects.toThrow(/refused: no method record\.take/);

    const r = await rig();
    const call = <T>(method: any, p?: unknown) => r.engine.call<T>("local", method, p);
    await expect(call("teach.begin", { app: "com.apple.Terminal", goal: "x" })).rejects.toThrow(/^closed:/);
    await expect(call("teach.begin", { app: "com.apple.Safari", goal: "x" })).rejects.toThrow(/^read-only:/);
    await expect(call("teach.begin", { app: "com.apple.Numbers", goal: "x" })).rejects.toThrow(/^not-running:/);
    await expect(call("teach.take")).rejects.toThrow(/refused: nothing to take/);
    expect(await call("teach.begin", { app: "com.apple.mail", goal: "x", who: "Clerk", speech: true })).toEqual({ id: "lesson-1" });
    await expect(call("teach.begin", { app: "com.apple.Notes", goal: "y" })).rejects.toThrow(/refused: a demonstration is already going on/);
    expect(await call("teach.poll")).toMatchObject({ state: "ask", steps: 0 });
    r.fake.show(shown());
    const piece = r.fake.speak({ at: 5 });
    const poll = await call<any>("teach.poll");
    expect(poll).toMatchObject({ state: "on", steps: 4, speech: [piece] });
    // Speech is handed out once.
    expect((await call<any>("teach.poll", { since: poll.seq })).speech).toBeUndefined();
    await call("teach.say", { text: "first", at: 5 });
    await call("teach.end", { how: "done" });
    expect(await call("teach.poll")).toMatchObject({ state: "done", steps: 4 });
    const taken = await call<any>("teach.take");
    expect(taken.app).toEqual({ id: "com.apple.mail", name: "Mail", version: "16.0" });
    // What was said first comes first, before the app and its window.
    expect(taken.steps.map((s: ComputerStep) => s.kind)).toEqual(["say", "app", "window", "click", "menu", "file", "click"]);
    expect(await call("teach.poll")).toMatchObject({ state: "off" });
    // Cancelled is said once.
    await call("teach.begin", { app: "com.apple.mail", goal: "x" });
    r.fake.pressCancel();
    expect(await call("teach.poll")).toMatchObject({ state: "cancelled" });
    expect(await call("teach.poll")).toMatchObject({ state: "off" });
    r.fake.personDid("com.apple.mail", shown().slice(0, 1));
    expect((await call<any>("record.take", { app: "com.apple.mail" })).steps).toHaveLength(1);
    expect((await call<any>("record.take", { app: "com.apple.mail" })).steps).toEqual([]);
  });
});

describe("computer_teach", () => {
  it("is a tool that changes nothing outside, with the app, the Mac and the goal", async () => {
    const r = await rig();
    expect(r.specs.get("teach")).toMatchObject({ effect: "local-write", source: true });
    expect(r.specs.get("teach").inputSchema.required).toEqual(["app", "machine", "goal"]);
    expect(r.specs.get("journal")).toMatchObject({ effect: "local-write" });
    expect(r.specs.get("journal").inputSchema.properties.action.enum).toEqual(["list", "read", "export", "forget"]);
  });

  it("says in words that an older app on the Mac must be updated, and calls nothing new", async () => {
    const r = await rig({ version: 1 });
    const no = await teach(r);
    expect(no).toContain("Update the Piomio app on MacBook");
    expect(r.fake.calls.filter((c) => c.startsWith("teach.") || c === "record.take")).toEqual([]);
    expect(r.teaching.state()).toEqual([]);
  });

  it("refuses a closed app, a look-only one, a background task and a Mac that is not ready, before anything is asked for", async () => {
    const r = await rig();
    expect(await teach(r, { app: "Terminal" })).toContain("Terminal is closed to agents (a terminal)");
    expect(await teach(r, { app: "Safari" })).toContain("Agents only look at Safari, so there is nothing to learn to do there");
    expect(await teach(r, { app: "Photoshop" })).toContain('No app "Photoshop" on MacBook');
    expect(await teach(r, {}, { background: true })).toBe("A demonstration needs the person at the Mac: ask them in the chat instead.");
    expect(await teach(r, { machine: "atlantis" })).toContain('No computer "atlantis"');
    expect(await teach(r, { goal: "" })).toBe("goal is required.");
    r.fake.status.permissions.accessibility = false;
    expect(await teach(r)).toContain("MacBook has not allowed Piomio: Accessibility (to use its apps)");
    r.fake.status.permissions.accessibility = true;
    r.fake.status.locked = true;
    expect(await teach(r)).toBe("MacBook is locked. Nothing unlocks it: tell the person.");
    expect(calls(r, "teach.begin")).toBe(0);
    expect(r.fake.acts).toEqual([]);
    expect(r.told).toEqual([]);
  });

  it("puts the bar up for the agent, follows the showing, and brings the recording to the journal, the workspace and the chat", async () => {
    const r = await rig();
    const said = await teach(r, {}, { taskId: "t1" });
    expect(said).toContain("A bar is up on MacBook asking the person to show this in Mail");
    expect(said).toContain("Nothing is recorded until they press Start there.");
    expect(said).toContain("What they say while showing is written into the recording.");
    expect(said).toMatch(/Tell them in one short sentence to press Start on MacBook and go ahead, and wait\.$/);
    expect(r.fake.teach).toMatchObject({ state: "ask", begun: { app: "com.apple.mail", goal: "export the invoice", who: "Clerk", speech: true } });
    const id = /demonstration (rec-[a-z0-9]+)/.exec(said)![1];
    expect(r.teaching.state()).toEqual([expect.objectContaining({ id, goal: "export the invoice", scope: "task", machine: "local", machineName: "MacBook", app: "com.apple.mail", appName: "Mail", state: "ask", steps: 0, speech: true })]);
    expect(r.teaching.in("local", "com.apple.Mail")).toBe(true);
    expect(r.teaching.in("local", "com.apple.Notes")).toBe(false);

    r.fake.show(shown(), { "1.jpg": Buffer.from("jpeg").toString("base64") });
    r.fake.show([{ kind: "highlight", at: Date.now() + 40, text: "Total 2 400", controls: [{ role: "button", name: "Pay" }], image: "1.jpg" }]);
    await expect.poll(() => r.teaching.state()[0]?.steps, { timeout: 3_000 }).toBe(5);
    expect(r.teaching.state()[0].state).toBe("on");

    r.fake.pressDone();
    await expect.poll(() => r.told.length, { timeout: 3_000 }).toBe(1);
    expect(r.teaching.state()).toEqual([]);
    expect(r.fake.teach.state).toBe("off");

    const rec = r.journal.get(id)!;
    expect(rec).toMatchObject({ id, kind: "teach", goal: "export the invoice", agentId: "clerk", machine: "local", machineName: "MacBook", app: { id: "com.apple.mail", name: "Mail", version: "16.0" } });
    expect(rec.steps.map((s) => s.kind)).toEqual(["app", "window", "click", "menu", "file", "click", "highlight"]);
    // The picture is next to the recording, under the name its step now uses.
    expect(rec.steps[6]).toMatchObject({ kind: "highlight", image: `${id}-1.jpg` });
    expect(r.journal.images(id).map((f) => f.split("/").pop())).toEqual([`${id}-1.jpg`]);

    expect(r.delivered).toEqual([`${id}.md`, `${id}.json`, `${id}-1.jpg`]);
    expect(r.files.get(`${id}.md`)!.toString()).toContain("4. Chose File > Export as PDF… (cmd+shift+e)");
    expect(JSON.parse(r.files.get(`${id}.json`)!.toString())).toEqual(rec);
    expect(r.files.get(`${id}-1.jpg`)!.toString()).toBe("jpeg");

    const note = r.told[0];
    expect(note).toMatchObject({ conversationId: "c1", taskId: "t1" });
    expect(note.text).toMatch(/^\[Computer\] The person finished showing you how to: export the invoice in Mail on MacBook \(the whole task\)\./);
    expect(note.text).toContain(`Files in your workspace: downloads/${id}.md, downloads/${id}.json, downloads/${id}-1.jpg.`);
    expect(note.text).toContain("3. Double-clicked row «Invoice 12»");
    expect(note.text).toContain("6. Clicked button «Send» — an action with consequences (computer_submit)");
    expect(note.text).toContain(`7. Pointed at this place (look here): «Total 2 400». Controls there: button «Pay». Picture: ${id}-1.jpg.`);
    expect(note.text).toContain("Follow the teach-on-computer skill");
    expect(note.text).toContain('hub_skill_save {apps: [{"id":"com.apple.mail","name":"Mail","version":"16.0"}], machine: "local", …}');
    expect(note.text).not.toContain("first ask in one short question");
  });

  it("starts an app that is not running, and says when the hub cannot write speech down", async () => {
    const r = await rig({ speech: false });
    const said = await teach(r, { app: "Numbers", scope: "step" });
    expect(said).toContain("asking the person to show this in Numbers");
    expect(said).toContain("Speech-to-text is not set up, so ask about the why afterwards.");
    expect(r.fake.acts).toEqual([{ method: "apps.open", app: "com.apple.Numbers" }]);
    expect(r.fake.teach.begun).toMatchObject({ app: "com.apple.Numbers", speech: false });
    r.fake.show([{ kind: "click", at: Date.now(), target: { role: "cell", name: "B2" }, count: 1 }]);
    r.fake.pressDone();
    await expect.poll(() => r.told.length, { timeout: 3_000 }).toBe(1);
    expect(r.told[0].text).toContain("in Numbers on MacBook (one step).");
    expect(r.told[0].text).toContain("Carry on with your task in Numbers using what the person showed, from a new computer_snapshot");
    expect(r.told[0].text).not.toContain("teach-on-computer");
  });

  it("tells the agent when the person cancels or never presses Start, and keeps nothing", async () => {
    const r = await rig();
    await teach(r);
    r.fake.pressCancel();
    await expect.poll(() => r.told.length, { timeout: 3_000 }).toBe(1);
    expect(r.told[0].text).toBe('[Computer] The person did not start the demonstration of "export the invoice" on MacBook: the bar waited for Start there and is gone (they pressed Cancel, or two minutes passed). Nothing was recorded. Ask in a sentence whether they are at that Mac and want to try again.');
    await teach(r);
    r.fake.show(shown());
    await expect.poll(() => r.teaching.state()[0]?.state, { timeout: 3_000 }).toBe("on");
    r.fake.pressCancel();
    await expect.poll(() => r.told.length, { timeout: 3_000 }).toBe(2);
    expect(r.told[1].text).toBe('[Computer] The person cancelled the demonstration of "export the invoice" on MacBook: nothing was recorded. Ask in a sentence whether to try again later.');
    expect(r.journal.list()).toEqual([]);
    expect(r.delivered).toEqual([]);
    expect(r.teaching.state()).toEqual([]);
    expect(calls(r, "teach.take")).toBe(0);
  });

  it("asks for no skill when Done came with nothing shown", async () => {
    const r = await rig();
    await teach(r);
    r.fake.pressStart();
    r.fake.pressDone();
    await expect.poll(() => r.told.length, { timeout: 3_000 }).toBe(1);
    expect(r.told[0].text).toContain("without doing anything in Mail: nothing was recorded");
    expect(r.told[0].text).toContain("Do not write a skill from it.");
    expect(r.told[0].text).not.toContain("teach-on-computer");
    expect(r.journal.list()).toEqual([]);
    expect(r.delivered).toEqual([]);
  });

  it("writes the person's speech down and places the words where they were said", async () => {
    const r = await rig();
    await teach(r);
    const at = Date.now();
    r.fake.show(shown(at));
    const piece = r.fake.speak({ at: at + 15, mimeType: "audio/webm;codecs=opus" });
    await expect.poll(() => r.fake.teach.said, { timeout: 3_000 }).toEqual([{ text: "words 1", at: at + 15 }]);
    expect(r.transcribed).toEqual([{ data: piece.data, mimeType: "audio/webm" }]);
    // Words alone are a recording too; and the last ones land though Done is already pressed.
    r.fake.speak({ at: at + 35 });
    r.fake.pressDone();
    await expect.poll(() => r.told.length, { timeout: 3_000 }).toBe(1);
    const rec = r.journal.list()[0];
    expect(r.journal.get(rec.id)!.steps.map((s) => (s.kind === "say" ? `say ${s.text}` : s.kind))).toEqual(["app", "window", "click", "menu", "say words 1", "file", "click", "say words 2"]);
    expect(r.told[0].text).toContain('5. The person said: "words 1"');
  });

  it("is one at a time on a Mac, and holds the agents in that app until it ends", async () => {
    const r = await rig({ wait: 0.3 });
    await open(r);
    await open(r, "Notes", { session: "s2", agent: "scout" });
    await teach(r);
    expect(await teach(r, { app: "Notes" }, { session: "s2", agent: "scout" })).toBe("The person is already showing something on MacBook: wait for that recording to come.");
    expect(calls(r, "teach.begin")).toBe(1);
    const started = Date.now();
    expect(await r.tool("snapshot")).toBe("The person is showing something in Mail on MacBook now. Wait for the recording. It comes to the chat as a message from the hub; do not retry at once.");
    expect(Date.now() - started).toBeGreaterThanOrEqual(250);
    // Another app on that Mac is not the lesson's.
    expect(await r.tool("snapshot", {}, { session: "s2", agent: "scout" })).toContain('[e1] button "New Note"');
    r.fake.show(shown());
    r.fake.pressDone();
    await expect.poll(() => r.told.length, { timeout: 3_000 }).toBe(1);
    expect(await r.tool("snapshot")).toContain('[e1] button "Send"');
  });

  it("gives up a demonstration when the Mac stops answering", async () => {
    const r = await rig();
    await teach(r);
    let late = 0;
    r.engine.now = () => Date.now() + late;
    r.engine.sleep = () => new Promise((res) => setTimeout(res, 5));
    r.fake.fail("teach.poll", "gone away");
    await settle(100);
    expect(r.teaching.state()).toHaveLength(1);
    late = 3 * 60_000;
    await expect.poll(() => r.told.length, { timeout: 3_000 }).toBe(1);
    expect(r.told[0].text).toBe('[Computer] The demonstration of "export the invoice" on MacBook ended without a recording: the Piomio app there stopped answering or was restarted. Ask in a sentence whether to try again.');
    expect(r.teaching.state()).toEqual([]);
  });
});

describe("computer_journal", () => {
  it("lists, reads, exports and forgets what the person showed", async () => {
    const r = await rig();
    expect(await r.tool("journal", { action: "list" })).toBe("The journal is empty.");
    await teach(r);
    r.fake.show(shown(), { "1.jpg": Buffer.from("jpeg").toString("base64") });
    r.fake.pressDone();
    await expect.poll(() => r.told.length, { timeout: 3_000 }).toBe(1);
    const id = r.journal.list()[0].id;
    expect(await r.tool("journal", { action: "list" })).toMatch(new RegExp(`^${id} · \\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d · demonstration «export the invoice» · Mail on MacBook · 6 steps$`));
    const read = await r.tool("journal", { action: "read", id });
    expect(read).toContain(`# Recording ${id}`);
    expect(read).toContain("In Mail (com.apple.mail) 16.0 on MacBook (machine \"local\")");
    r.delivered.length = 0;
    expect(await r.tool("journal", { action: "export", id }, { session: "s9" })).toBe(`Exported to your workspace: downloads/${id}.md, downloads/${id}.json, downloads/${id}-1.jpg.`);
    expect(r.delivered).toEqual([`${id}.md`, `${id}.json`, `${id}-1.jpg`]);
    expect(await r.tool("journal", { action: "read" })).toContain("Parameter id is required");
    expect(await r.tool("journal", { action: "read", id: "rec-nothere" })).toBe("No recording rec-nothere: it was forgotten or is older than 30 days.");
    expect(await r.tool("journal", { action: "forget", id: "../../etc" })).toContain("id must be a recording id");
    expect(await r.tool("journal", { action: "forget" })).toBe("Pass id, or day: today or all.");
    expect(await r.tool("journal", { action: "dismiss", id })).toBe("Parameter action must be list, read, export or forget.");
    const picture = r.journal.images(id)[0];
    expect(await r.tool("journal", { action: "forget", id })).toBe("Forgotten: 1 recording(s).");
    expect(existsSync(picture)).toBe(false);
    expect(await r.tool("journal", { action: "forget", day: "all" })).toBe("Forgotten: 0 recording(s).");
  });
});

describe("Teach in the live view", () => {
  async function watched(o?: Parameters<typeof rig>[0]) {
    const r = await rig(o);
    await open(r);
    r.view.onMessage({ type: "watch", on: true, id: "v1" });
    return r;
  }

  it("starts a demonstration nobody asked for in the session's app, for the agent whose chat is open when it can work on a computer", async () => {
    const r = await watched();
    expect(r.view.state().sessions[0]).toMatchObject({ canTeach: true });
    expect(r.view.state().teach).toEqual([]);
    r.view.onMessage({ type: "teach", on: true, session: "s1", chatAgent: "scout" });
    await expect.poll(() => r.fake.teach.state, { timeout: 3_000 }).toBe("ask");
    // Nobody asks for this one: the bar names no agent and no goal.
    expect(r.fake.teach.begun).toEqual({ app: "com.apple.mail", goal: "", speech: true });
    await expect.poll(() => lessons(r), { timeout: 3_000 }).toEqual([expect.objectContaining({ machine: "local", machineName: "MacBook", app: "com.apple.mail", appName: "Mail", goal: "", state: "ask", steps: 0 })]);
    r.fake.show(shown());
    await expect.poll(() => lessons(r)?.[0], { timeout: 3_000 }).toMatchObject({ state: "on", steps: 4 });
    r.fake.pressDone();
    await expect.poll(() => r.told.length, { timeout: 3_000 }).toBe(1);
    // Scout's own lesson, in its own dialog; it has no session here, so the files wait in the journal.
    expect(r.told[0]).toMatchObject({ agentId: "scout" });
    expect(r.told[0].conversationId).toBeUndefined();
    expect(r.told[0].text).toContain("The person finished showing you something in Mail on MacBook (the whole task). They pressed Teach in the computer's live view: you did not ask for it.");
    expect(r.told[0].text).toContain("(computer_journal export puts its files into your workspace)");
    expect(r.told[0].text).toContain("Unless it is clear, first ask in one short question what this was for.");
    expect(r.delivered).toEqual([]);
    await expect.poll(() => lessons(r), { timeout: 3_000 }).toEqual([]);
  });

  it("is the working agent's lesson when the open chat's agent cannot work on a computer, or no chat is open", async () => {
    const r = await watched();
    r.view.onMessage({ type: "teach", on: true, session: "s1", chatAgent: "poet" });
    await expect.poll(() => r.fake.teach.state, { timeout: 3_000 }).toBe("ask");
    r.fake.show(shown());
    r.fake.pressDone();
    await expect.poll(() => r.told.length, { timeout: 3_000 }).toBe(1);
    expect(r.told[0]).toMatchObject({ agentId: "clerk" });
    expect(r.told[0].text).toContain("you did not ask for it");
    // Its session's workspace gets the files.
    expect(r.delivered).toHaveLength(2);
    r.view.onMessage({ type: "teach", on: true, session: "s1" });
    await expect.poll(() => r.fake.teach.state, { timeout: 3_000 }).toBe("ask");
    r.fake.show(shown());
    r.fake.pressDone();
    await expect.poll(() => r.told.length, { timeout: 3_000 }).toBe(2);
    expect(r.told[1]).toMatchObject({ agentId: "clerk" });
  });

  it("ends one with the view's Cancel and Done, as the bar's buttons do", async () => {
    const r = await watched();
    r.view.onMessage({ type: "teach", on: true, session: "s1" });
    await expect.poll(() => lessons(r)?.length, { timeout: 3_000 }).toBe(1);
    r.view.onMessage({ type: "teach", on: false, machine: "local", how: "cancel" });
    await expect.poll(() => r.fake.teach.state, { timeout: 3_000 }).toBe("off");
    expect(calls(r, "teach.end")).toBe(1);
    await expect.poll(() => lessons(r), { timeout: 3_000 }).toEqual([]);
    // Nobody asked for it, so nobody is told it was cancelled.
    await settle();
    expect(r.told).toEqual([]);

    r.view.onMessage({ type: "teach", on: true, session: "s1" });
    await expect.poll(() => lessons(r)?.length, { timeout: 3_000 }).toBe(1);
    r.fake.show(shown());
    r.view.onMessage({ type: "teach", on: false, machine: "local", how: "done" });
    await expect.poll(() => r.told.length, { timeout: 3_000 }).toBe(1);
    expect(calls(r, "teach.end")).toBe(2);
    expect(r.journal.list()).toHaveLength(1);
  });

  it("offers no Teach for an older app or a look-only one, and says why one did not start", async () => {
    const old = await watched({ version: 1 });
    expect(old.view.state().sessions[0]).toMatchObject({ canTeach: false });
    old.emitted.length = 0;
    old.view.onMessage({ type: "teach", on: true, session: "s1" });
    await expect.poll(() => old.emitted.find((e) => e.channel === "error")?.payload, { timeout: 3_000 }).toMatchObject({ id: "s1", code: "teach.old", machine: "MacBook", app: "Mail" });
    expect(old.fake.calls.filter((c) => c.startsWith("teach."))).toEqual([]);

    const r = await rig();
    await open(r, "Safari");
    expect(r.view.state().sessions[0]).toMatchObject({ canTeach: false });
    r.fake.status.locked = true;
    r.view.onMessage({ type: "teach", on: true, session: "s1" });
    await expect.poll(() => r.emitted.find((e) => e.channel === "error")?.payload, { timeout: 3_000 }).toMatchObject({ code: "teach.locked" });
  });
});

describe("what the person does while an agent works", () => {
  async function inTextEdit(o?: Parameters<typeof rig>[0]) {
    const r = await rig(o);
    await open(r, "TextEdit");
    await r.tool("snapshot");
    r.view.onMessage({ type: "watch", on: true, id: "v1" });
    await expect.poll(() => r.engine.sessions.get("s1")!.frame, { timeout: 3_000 }).toBeTruthy();
    r.fake.acts.length = 0;
    return r;
  }
  const input = (r: Rig, event: string, more: Record<string, unknown>) => r.view.onMessage({ type: "input", session: "s1", event, ...more });
  const acted = (r: Rig, n: number) => expect.poll(() => r.fake.acts.length, { timeout: 3_000 }).toBe(n);

  it("rides on the agent's next result once, in words, from the live view", async () => {
    const r = await inTextEdit();
    r.view.onMessage({ type: "control", session: "s1", on: true });
    input(r, "click", { x: 0.02, y: 0.03 });
    input(r, "click", { x: 0.5, y: 0.5 });
    input(r, "text", { text: "h" });
    input(r, "text", { text: "i" });
    input(r, "key", { keys: "cmd+b" });
    await acted(r, 5);
    // Still in the person's hands: the agent is held and hears nothing yet.
    expect(await r.tool("snapshot")).toBe("The person is driving TextEdit from the live view now. Wait until they hand it back; do not retry at once.");
    r.view.onMessage({ type: "control", session: "s1", on: false });
    const snap = await r.tool("snapshot");
    expect(snap).toContain('[e1] button "Bold"');
    const hint = snap.slice(snap.indexOf("While you waited"));
    expect(hint).toMatch(/^While you waited, the person did this in TextEdit \(\d{4}-\d\d-\d\d \d\d:\d\d\):\n1\. Clicked button «Bold»\n2\. Typed «hi» into text area\n3\. Pressed cmd\+b\n/);
    expect(hint).toMatch(/take a new computer_snapshot before acting\.$/);
    expect(await r.tool("snapshot")).not.toContain("While you waited");
    // A result with a picture carries it as words after the picture.
    r.view.onMessage({ type: "control", session: "s1", on: true });
    input(r, "wheel", { x: 0.5, y: 0.5, dy: 3 });
    await acted(r, 6);
    r.view.onMessage({ type: "control", session: "s1", on: false });
    const look = await r.raw("look");
    expect(look.content.map((c) => c.type)).toEqual(["image", "text", "text"]);
    expect((look.content[2] as any).text).toContain("1. Scrolled the window");
  });

  it("keeps no value typed into a password field, or into a field no click named", async () => {
    const r = await rig();
    await open(r);
    await r.tool("snapshot");
    r.view.onMessage({ type: "watch", on: true, id: "v1" });
    await expect.poll(() => r.engine.sessions.get("s1")!.frame, { timeout: 3_000 }).toBeTruthy();
    r.fake.acts.length = 0;
    r.view.onMessage({ type: "control", session: "s1", on: true });
    // The password field (10..210 × 420..440 of 800 × 600), then Tab to wherever, then more typing.
    input(r, "click", { x: 0.1, y: 430 / 600 });
    input(r, "text", { text: "hunter2" });
    input(r, "key", { keys: "tab" });
    input(r, "text", { text: "4242 4242" });
    input(r, "click", { x: 0.9, y: 0.9 });
    await acted(r, 5);
    r.view.onMessage({ type: "control", session: "s1", on: false });
    const snap = await r.tool("snapshot");
    expect(snap).toContain("1. Typed a secret into password field «Password» (not recorded)\n2. Typed into the field that has the keyboard (what was typed was not kept)\n3. Clicked a spot of the window with no control «720, 540»");
    expect(snap).not.toContain("hunter2");
    expect(snap).not.toContain("4242");
  });

  it("carries what the person did at the Mac itself, once they were in the app", async () => {
    const r = await inTextEdit({ wait: 0.3 });
    const s = r.engine.sessions.get("s1")!;
    let late = 0;
    r.engine.now = () => Date.now() + late;
    // Nothing the person did: the Mac is not asked.
    await r.tool("snapshot");
    expect(calls(r, "record.take")).toBe(0);
    const at = Date.now();
    r.fake.personDid("com.apple.TextEdit", [
      { kind: "menu", at: at + 50, path: ["Format", "Make Plain Text"], keys: "cmd+shift+t" },
      { kind: "type", at: at + 60, target: { role: "text area", name: "" }, value: "Dear Anna" },
    ]);
    r.fake.personIn("com.apple.TextEdit", 100);
    await expect.poll(() => s.personAt, { timeout: 3_000 }).toBeGreaterThan(0);
    // They are still there: the agent stands back and hears nothing yet.
    expect(await r.tool("snapshot")).toContain("The person is using TextEdit on MacBook themselves right now");
    expect(calls(r, "record.take")).toBe(0);
    late = 4_000;
    const snap = await r.tool("snapshot");
    expect(snap).toContain("While you waited, the person did this in TextEdit");
    expect(snap).toContain("1. Chose Format > Make Plain Text (cmd+shift+t)\n2. Typed «Dear Anna» into text area");
    expect(calls(r, "record.take")).toBe(1);
    expect(r.hubCalls.find((c) => c.method === "record.take")).toMatchObject({ params: { app: "com.apple.TextEdit" }, sessionId: "s1", agentId: "clerk" });
    // Told once, and the Mac is not asked again until they are back.
    expect(await r.tool("snapshot")).not.toContain("While you waited");
    expect(calls(r, "record.take")).toBe(1);
  });

  it("asks an older app for nothing it does not know", async () => {
    const r = await inTextEdit({ version: 1 });
    const s = r.engine.sessions.get("s1")!;
    let late = 0;
    r.engine.now = () => Date.now() + late;
    r.fake.personIn("com.apple.TextEdit", 1);
    await expect.poll(() => s.personAt, { timeout: 3_000 }).toBeGreaterThan(0);
    late = 4_000;
    expect(await r.tool("snapshot")).not.toContain("While you waited");
    expect(r.fake.calls.filter((c) => c === "record.take" || c.startsWith("teach."))).toEqual([]);
    // The live view's own steps still reach the agent.
    r.view.onMessage({ type: "control", session: "s1", on: true });
    input(r, "click", { x: 0.02, y: 0.03 });
    await acted(r, 1);
    r.view.onMessage({ type: "control", session: "s1", on: false });
    expect(await r.tool("snapshot")).toContain("1. Clicked button «Bold»");
  });

  it("does not tell the demonstration again as a hint", async () => {
    const r = await inTextEdit();
    const s = r.engine.sessions.get("s1")!;
    let late = 0;
    r.engine.now = () => Date.now() + late;
    const before = Date.now() - 60_000;
    r.fake.personDid("com.apple.TextEdit", [{ kind: "click", at: before, target: { role: "button", name: "Bold" }, count: 1 }]);
    await r.tool("teach", { app: "TextEdit", machine: "local", goal: "format a letter" });
    r.fake.show([{ kind: "click", at: Date.now() + 1000, target: { role: "button", name: "Italic" }, count: 1 }]);
    // The Mac kept the same input as a takeover: the app was the agent's.
    r.fake.personDid("com.apple.TextEdit", [{ kind: "click", at: Date.now() + 1000, target: { role: "button", name: "Italic" }, count: 1 }]);
    r.fake.personIn("com.apple.TextEdit", 100);
    await expect.poll(() => s.personAt, { timeout: 3_000 }).toBeGreaterThan(0);
    r.fake.pressDone();
    await expect.poll(() => r.told.length, { timeout: 3_000 }).toBe(1);
    late = 4_000;
    const snap = await r.tool("snapshot");
    // What they did before the demonstration is still news; the demonstration came as its recording.
    expect(snap).toContain("1. Clicked button «Bold»");
    expect(snap).not.toContain("Italic");
  });
});

describe("a skill's computer", () => {
  it("names the app's and the computer's ids in computer_app, and takes only the session's computer in computer_submit", async () => {
    const r = await rig();
    expect(await open(r)).toContain('You work in Mail (app "com.apple.mail") on MacBook (machine "local") now');
    await r.tool("snapshot");
    r.fake.acts.length = 0;
    const yes = { ref: "e1", label: "Send", app: "com.apple.mail", description: "send the reply" };
    expect(await r.tool("submit", { ...yes, machine: "another" })).toBe('You work on MacBook (machine "local"), not on "another": the approval would be for another computer. Pass machine: "local".');
    expect(r.fake.acts).toEqual([]);
    expect(await r.tool("submit", { ...yes, machine: "local" })).toContain('Pressed button "Send"');
    // A name is no error: it only matches no rule, so the person is asked.
    expect(await r.tool("submit", { ...yes, app: "Mail", machine: "MacBook" })).toContain('Pressed button "Send"');
    expect(r.specs.get("submit").inputSchema.properties.machine).toBeTruthy();
    expect(r.specs.get("submit").inputSchema.required).toEqual(["label", "app", "description"]);
  });

  it("says whose session every tool's call to a Mac is for, and leaves the live view's own calls without one", async () => {
    const r = await rig();
    await r.tool("apps", { machine: "local" });
    await open(r);
    await r.tool("snapshot");
    await r.tool("click", { ref: "e4" });
    await r.tool("text");
    await r.tool("key", { keys: "tab" });
    await r.tool("setup", { machine: "local" });
    await teach(r, { app: "Notes" });
    const byTools = r.hubCalls.filter((c) => !["activity", "teach.poll"].includes(c.method));
    expect(byTools.map((c) => c.method)).toEqual(["apps.list", "status", "apps.list", "tree", "act", "text", "key.info", "act", "status", "status", "apps.list", "teach.begin"]);
    for (const c of byTools) expect(c, c.method).toMatchObject({ sessionId: "s1", agentId: "clerk", machine: "local" });
    r.view.onMessage({ type: "watch", on: true, id: "v1" });
    await expect.poll(() => r.hubCalls.some((c) => c.method === "frame"), { timeout: 3_000 }).toBe(true);
    await expect.poll(() => r.hubCalls.some((c) => c.method === "teach.poll"), { timeout: 3_000 }).toBe(true);
    for (const c of r.hubCalls.filter((x) => ["activity", "teach.poll", "frame"].includes(x.method))) expect(c.sessionId, c.method).toBeUndefined();
  });
});
