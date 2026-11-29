// The journal of what the person showed in an app: files in a folder of the plugin's data, kept 30 days.

import { describe, expect, it } from "vitest";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Journal } from "../server/journal.ts";
import type { Recording } from "../server/recording.ts";

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 10, 29, 9, 0);

const dir = () => join(mkdtempSync(join(tmpdir(), "computer-journal-")), "journal");

function shown(id: string, at: number): Recording {
  return {
    id,
    kind: "teach",
    goal: "export the invoice",
    agentId: "clerk",
    machine: "local",
    machineName: "MacBook",
    app: { id: "com.apple.mail", name: "Mail" },
    startedAt: at,
    endedAt: at + 60_000,
    steps: [
      { kind: "app", at, app: "com.apple.mail", name: "Mail" },
      { kind: "click", at, target: { role: "row", name: "Invoice 12" }, count: 2 },
      { kind: "menu", at, path: ["File", "Export as PDF…"] },
    ],
  };
}

describe("the computer's journal", () => {
  it("saves, lists newest first, keeps pictures with their recording and forgets them together", () => {
    const j = new Journal({ dir: dir(), now: () => T0 });
    const a = shown(j.newId(), T0);
    const b = shown(j.newId(), T0 + 1000);
    j.save(a);
    j.save(b);
    expect(j.writeImage(a.id, "2.jpg", Buffer.from("two"))).toBe(`${a.id}-2.jpg`);
    expect(j.writeImage(a.id, "10.jpg", Buffer.from("ten"))).toBe(`${a.id}-10.jpg`);
    expect(j.list()).toEqual([
      { id: b.id, kind: "teach", goal: "export the invoice", app: "Mail", machineName: "MacBook", startedAt: T0 + 1000, endedAt: T0 + 61_000, steps: 3 },
      { id: a.id, kind: "teach", goal: "export the invoice", app: "Mail", machineName: "MacBook", startedAt: T0, endedAt: T0 + 60_000, steps: 3 },
    ]);
    expect(j.list(1).map((r) => r.id)).toEqual([b.id]);
    expect(j.get(a.id)).toEqual(a);
    // In the order the person framed them, not as text sorts.
    expect(j.images(a.id)).toEqual([join(j.dir, `${a.id}-2.jpg`), join(j.dir, `${a.id}-10.jpg`)]);
    expect(j.images(b.id)).toEqual([]);
    expect(j.forget({ id: a.id })).toBe(1);
    expect(existsSync(join(j.dir, `${a.id}-2.jpg`))).toBe(false);
    expect(j.forget({ id: a.id })).toBe(0);
    expect(j.list().map((r) => r.id)).toEqual([b.id]);
  });

  it("forgets today's or all of them on request", () => {
    let now = T0;
    const j = new Journal({ dir: dir(), now: () => now });
    j.save(shown(j.newId(), T0));
    now = T0 + DAY;
    const today = shown(j.newId(), now);
    j.save(today);
    expect(j.forget({ day: "today" })).toBe(1);
    expect(j.get(today.id)).toBeUndefined();
    expect(j.list()).toHaveLength(1);
    expect(j.forget({ day: "all" })).toBe(1);
    expect(j.list()).toEqual([]);
  });

  it("drops recordings after 30 days and beyond the newest ones", () => {
    let now = T0;
    const j = new Journal({ dir: dir(), now: () => now, max: 3 });
    const old = shown(j.newId(), T0);
    j.save(old);
    j.writeImage(old.id, "1.jpg", Buffer.from("old"));
    now = T0 + 31 * DAY;
    const ids = [1, 2, 3, 4].map((i) => {
      const r = shown(j.newId(), now - (5 - i) * 1000);
      j.save(r);
      return r.id;
    });
    expect(j.get(old.id)).toBeUndefined();
    expect(existsSync(join(j.dir, `${old.id}-1.jpg`))).toBe(false);
    expect(j.list().map((r) => r.id)).toEqual(ids.slice(1).reverse());
    // 500 recordings and 30 days when nothing else is said.
    const plain = new Journal({ dir: dir(), now: () => now });
    const kept = shown(plain.newId(), now - 29 * DAY);
    const gone = shown(plain.newId(), now - 30 * DAY - 60_001);
    plain.save(gone);
    plain.save(kept);
    expect(plain.list().map((r) => r.id)).toEqual([kept.id]);
  });

  it("takes no id or picture name that could leave its folder", () => {
    const j = new Journal({ dir: dir(), now: () => T0 });
    expect(() => j.save(shown("../../etc/passwd", T0))).toThrow(/bad recording id/);
    expect(() => j.writeImage("../x", "1.jpg", Buffer.from("x"))).toThrow(/bad recording id/);
    expect(() => j.images("rec-1/..")).toThrow(/bad recording id/);
    expect(() => j.forget({ id: "REC 1" })).toThrow(/bad recording id/);
    const id = j.newId();
    expect(id).toMatch(/^rec-[a-z0-9]+$/);
    expect(() => j.writeImage(id, "../1.jpg", Buffer.from("x"))).toThrow(/bad picture name/);
    // Reading one that cannot be there is just "none".
    expect(j.get("../../etc/passwd")).toBeUndefined();
  });
});
