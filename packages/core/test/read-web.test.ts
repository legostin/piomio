import { beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db.ts";
import { Store } from "../src/store.ts";
import { EventBus } from "../src/bus.ts";
import { AuditLog } from "../src/audit.ts";
import { setReadWeb } from "../src/read-web.ts";

describe("a task's read-any-site grant", () => {
  let store: Store;
  let audit: AuditLog;
  let bus: EventBus;
  const task = (parentTaskId?: string) => store.createTask({ agentId: "desk", title: "Dossier", goal: "Dossier", background: true, createdBy: "user", ...(parentTaskId ? { parentTaskId } : {}) });

  beforeEach(() => {
    const db = openDb(join(mkdtempSync(join(tmpdir(), "read-web-")), "hub.db"));
    bus = new EventBus(); store = new Store(db, bus); audit = new AuditLog(db);
  });

  it("is kept on the task and audited", () => {
    const t = task();
    const seen: string[] = [];
    bus.on("task.updated", (u) => seen.push(u.id));
    expect(store.taskReadsWeb(t.id)).toBe(false);
    setReadWeb({ store, audit, bus }, t.id, true, "web");
    expect(store.getTask(t.id)?.readWeb).toBe(true);
    expect(store.taskReadsWeb(t.id)).toBe(true);
    expect(seen).toContain(t.id);
    const entry = audit.list({ action: "task.read_web" })[0];
    expect(entry?.target).toBe(t.id);
    expect(entry?.data).toMatchObject({ on: true, via: "web" });
  });

  it("reaches child tasks while the parent holds it and is running", () => {
    const parent = task();
    const child = task(parent.id);
    const grandchild = task(child.id);
    setReadWeb({ store, audit, bus }, parent.id, true, "web");
    expect(store.taskReadsWeb(grandchild.id)).toBe(true);
    setReadWeb({ store, audit, bus }, parent.id, false, "api");
    expect(store.taskReadsWeb(child.id)).toBe(false);
    setReadWeb({ store, audit, bus }, parent.id, true, "web");
    store.updateTask(parent.id, { status: "done" });
    expect(store.taskReadsWeb(child.id)).toBe(false);
  });

  it("is false for an unknown task", () => {
    expect(store.taskReadsWeb("t_missing")).toBe(false);
    expect(setReadWeb({ store, audit, bus }, "t_missing", true, "web")).toBeUndefined();
  });
});
