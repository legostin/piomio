// Tasks wait their turn in the order they were made, also when several were made within one millisecond (one request
// that starts a few tasks of a project with room for one at a time).
import { describe, expect, it } from "vitest";
import { openDb } from "../src/db.ts";
import { EventBus } from "../src/bus.ts";
import { Store } from "../src/store.ts";

describe("the task queue", () => {
  it("lists tasks made in the same millisecond newest first, so the oldest runs first", () => {
    const store = new Store(openDb(":memory:"), new EventBus());
    const made = ["one", "two", "three"].map((title) => store.createTask({ agentId: "a", title, goal: title, background: false, createdBy: "user" }));
    store.db.prepare("update tasks set created_at = ?").run("2026-12-05T10:00:00.000Z");
    const queued = store.listTasks({ status: ["queued"] }).map((t) => t.title);
    expect(queued).toEqual(made.map((t) => t.title).reverse());
  });
});
