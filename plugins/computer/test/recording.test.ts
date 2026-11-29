// What the person did in an app, in words for the model: each kind of step, a whole recording, a hint.

import { describe, expect, it } from "vitest";
import type { ComputerStep } from "@piomio/shared";
import { addStep, hintText, stepText, toMarkdown, type Recording } from "../server/recording.ts";

const T0 = new Date(2026, 10, 29, 10, 15).getTime();
const button = (name: string) => ({ role: "button", name });
const field = (name: string) => ({ role: "text field", name });

describe("a step in words", () => {
  it("words every kind of step, with the names computer_snapshot shows", () => {
    const lines: Array<[ComputerStep, string]> = [
      [{ kind: "app", at: T0, app: "com.apple.mail", name: "Mail", version: "16.0" }, "In Mail (com.apple.mail), version 16.0"],
      [{ kind: "app", at: T0, app: "com.apple.TextEdit", name: "TextEdit" }, "In TextEdit (com.apple.TextEdit)"],
      [{ kind: "window", at: T0, title: "Inbox" }, "Window «Inbox»"],
      [{ kind: "window", at: T0, title: "" }, "A window with no title"],
      [{ kind: "click", at: T0, target: button("Save"), count: 1 }, "Clicked button «Save»"],
      [{ kind: "click", at: T0, target: { role: "row", name: "Invoice 12" }, count: 2 }, "Double-clicked row «Invoice 12»"],
      [{ kind: "click", at: T0, target: { role: "text area", name: "" }, count: 3 }, "Clicked 3 times on text area"],
      [{ kind: "click", at: T0, target: { role: "row", name: "Invoice 12" }, count: 1, button: "right" }, "Right-clicked row «Invoice 12»"],
      [{ kind: "menu", at: T0, path: ["File", "Export as PDF…"], keys: "cmd+shift+e" }, "Chose File > Export as PDF… (cmd+shift+e)"],
      [{ kind: "menu", at: T0, path: ["Format", "Make Plain Text"] }, "Chose Format > Make Plain Text"],
      [{ kind: "type", at: T0, target: field("Subject"), value: "hello" }, "Typed «hello» into text field «Subject»"],
      [{ kind: "type", at: T0, target: { role: "secure text field", name: "Password", secure: true }, secret: true }, "Typed a secret into secure text field «Password» (not recorded)"],
      [{ kind: "type", at: T0, target: { role: "the field that has the keyboard", name: "" } }, "Typed into the field that has the keyboard (what was typed was not kept)"],
      [{ kind: "key", at: T0, keys: "enter", count: 1 }, "Pressed enter"],
      [{ kind: "key", at: T0, keys: "down", count: 3, target: { role: "row", name: "Invoice 12" } }, "Pressed down ×3 in row «Invoice 12»"],
      [{ kind: "scroll", at: T0, count: 1 }, "Scrolled the window"],
      [{ kind: "scroll", at: T0, count: 4 }, "Scrolled the window (×4)"],
      [{ kind: "drag", at: T0, from: { role: "row", name: "Invoice 12" }, to: { role: "row", name: "Archive" } }, "Dragged row «Invoice 12» onto row «Archive»"],
      [{ kind: "drag", at: T0 }, "Dragged something in the window"],
      [{ kind: "file", at: T0, panel: "save", name: "report.pdf" }, "Answered the save panel: «report.pdf»"],
      [{ kind: "file", at: T0, panel: "open" }, "Answered the open panel"],
      [
        { kind: "highlight", at: T0, text: "Total 2 400", controls: [button("Pay"), field("Amount")], image: "rec-1-1.jpg" },
        "Pointed at this place (look here): «Total 2 400». Controls there: button «Pay», text field «Amount». Picture: rec-1-1.jpg.",
      ],
      [{ kind: "highlight", at: T0, text: "", controls: [] }, "Pointed at this place (look here): (no text)."],
      [{ kind: "say", at: T0, text: "the cheapest one" }, 'The person said: "the cheapest one"'],
    ];
    for (const [step, line] of lines) expect(stepText(step)).toBe(line);
  });

  it("marks what acts with consequences, as computer_click would refuse it", () => {
    const tail = " — an action with consequences (computer_submit)";
    expect(stepText({ kind: "click", at: T0, target: button("Send"), count: 1 })).toBe(`Clicked button «Send»${tail}`);
    expect(stepText({ kind: "click", at: T0, target: button("Отправить"), count: 1 })).toBe(`Clicked button «Отправить»${tail}`);
    expect(stepText({ kind: "menu", at: T0, path: ["Message", "Send"], keys: "cmd+shift+d" })).toBe(`Chose Message > Send (cmd+shift+d)${tail}`);
    expect(stepText({ kind: "menu", at: T0, path: ["File", "Move to Trash"] })).toBe(`Chose File > Move to Trash${tail}`);
    // A row is picked, not "done"; a context menu only opens.
    expect(stepText({ kind: "click", at: T0, target: { role: "row", name: "Send the report" }, count: 1 })).toBe("Clicked row «Send the report»");
    expect(stepText({ kind: "click", at: T0, target: button("Delete"), count: 1, button: "right" })).toBe("Right-clicked button «Delete»");
  });
});

describe("a recording in words", () => {
  const rec: Recording = {
    id: "rec-1",
    kind: "teach",
    goal: "export the invoice",
    agentId: "clerk",
    machine: "local",
    machineName: "MacBook",
    app: { id: "com.apple.mail", name: "Mail", version: "16.0" },
    startedAt: T0,
    endedAt: T0 + 3 * 60_000,
    steps: [
      { kind: "app", at: T0, app: "com.apple.mail", name: "Mail", version: "16.0" },
      { kind: "window", at: T0, title: "Inbox" },
      { kind: "click", at: T0 + 1000, target: { role: "row", name: "Invoice 12" }, count: 2 },
      { kind: "menu", at: T0 + 2000, path: ["File", "Export as PDF…"] },
    ],
  };

  it("starts with what was shown, where, how long and how many steps", () => {
    const md = toMarkdown(rec);
    expect(md.split("\n")[0]).toBe("# Recording rec-1");
    expect(md).toContain('The person showed how to: export the invoice. In Mail (com.apple.mail) 16.0 on MacBook (machine "local"), 2026-11-29 10:15, 3 min, 4 steps.');
    expect(md).toContain("3. Double-clicked row «Invoice 12»\n4. Chose File > Export as PDF…");
    expect(toMarkdown({ ...rec, goal: undefined, steps: [] })).toContain("The person showed a task. In Mail");
    expect(toMarkdown({ ...rec, steps: [] })).toContain("(no steps)");
  });

  it("makes a hint that ends with the advice to look again", () => {
    const hint = hintText([{ kind: "click", at: T0, target: button("Bold"), count: 1 }, { kind: "type", at: T0 + 500, target: { role: "text area", name: "" }, value: "hi" }], "TextEdit", T0);
    expect(hint.split("\n")[0]).toBe("While you waited, the person did this in TextEdit (2026-11-29 10:15):");
    expect(hint).toContain("1. Clicked button «Bold»\n2. Typed «hi» into text area");
    expect(hint).toMatch(/take a new computer_snapshot before acting\.$/);
  });
});

describe("the person's input from the live view, as steps", () => {
  const steps = (...all: ComputerStep[]) => {
    const out: ComputerStep[] = [];
    for (const s of all) addStep(out, s);
    return out;
  };
  const body = { role: "text area", name: "Message" };

  it("folds a second press into a double click, and the click that put the cursor into typing there", () => {
    expect(steps({ kind: "click", at: T0, target: button("Open"), count: 1 }, { kind: "click", at: T0 + 200, target: button("Open"), count: 2 })).toEqual([{ kind: "click", at: T0, target: button("Open"), count: 2 }]);
    expect(
      steps({ kind: "click", at: T0, target: body, count: 1 }, { kind: "type", at: T0 + 100, target: body, value: "h" }, { kind: "type", at: T0 + 200, target: body, value: "i" }),
    ).toEqual([{ kind: "type", at: T0, target: body, value: "hi" }]);
    // Two clicks far apart are two clicks.
    expect(steps({ kind: "click", at: T0, target: button("Next"), count: 1 }, { kind: "click", at: T0 + 5000, target: button("Next"), count: 1 })).toHaveLength(2);
  });

  it("takes a character back on backspace, skips Tab, counts a repeated key and a wheel", () => {
    const typed = steps({ kind: "type", at: T0, target: body, value: "hi" }, { kind: "key", at: T0 + 1, keys: "backspace", count: 1 }, { kind: "key", at: T0 + 2, keys: "tab", count: 1 });
    expect(typed).toEqual([{ kind: "type", at: T0, target: body, value: "h" }]);
    expect(steps({ kind: "key", at: T0, keys: "down", count: 1 }, { kind: "key", at: T0 + 1, keys: "down", count: 1 }, { kind: "scroll", at: T0 + 2, count: 1 }, { kind: "scroll", at: T0 + 3, count: 1 })).toEqual([
      { kind: "key", at: T0, keys: "down", count: 2 },
      { kind: "scroll", at: T0 + 2, count: 2 },
    ]);
  });

  it("keeps no value for a password field or a field it does not know, and stops at the most steps", () => {
    const secret = { role: "password field", name: "Password", secure: true as const };
    expect(steps({ kind: "type", at: T0, target: secret, secret: true }, { kind: "type", at: T0 + 1, target: secret, secret: true })).toEqual([{ kind: "type", at: T0, target: secret, secret: true }]);
    const unknown = { role: "the field that has the keyboard", name: "" };
    expect(steps({ kind: "type", at: T0, target: unknown }, { kind: "type", at: T0 + 1, target: unknown })).toEqual([{ kind: "type", at: T0, target: unknown }]);
    const out: ComputerStep[] = [];
    for (let i = 0; i < 120; i++) addStep(out, { kind: "click", at: T0 + i * 1000, target: button(`B${i}`), count: 1 });
    expect(out).toHaveLength(100);
  });
});
