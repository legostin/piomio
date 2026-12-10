// The reviews table (projects/reviews.ts): one row per review a person checks, replicated, every write told on the bus.
import { describe, expect, it } from "vitest";
import type { Review } from "@piomio/shared";
import { openDb } from "../src/db.ts";
import { EventBus } from "../src/bus.ts";
import { MAIN_TABLES } from "../src/cluster.ts";
import { ReviewStore } from "../src/projects/reviews.ts";

function make() {
  const db = openDb(":memory:");
  const bus = new EventBus();
  const seen: Review[] = [];
  bus.on("review.updated", (r) => seen.push(r));
  return { s: new ReviewStore(db, bus), seen };
}

const input = (o: Partial<Review> = {}) => ({ taskId: "t1", nodeId: "you", round: 0, summary: "Did it", items: [{ id: "i1", title: "Cache", evidence: [] }, { id: "i2", title: "Docs", evidence: [] }], ...o });

describe("the review store", () => {
  it("keeps a review open, with an id and a time", () => {
    const { s, seen } = make();
    const r = s.create(input());
    expect(r.id).toMatch(/^rv_/);
    expect(r.status).toBe("open");
    expect(r.createdAt).toBeTruthy();
    expect(s.get(r.id)).toEqual(r);
    expect(s.open("t1")).toEqual(r);
    expect(seen).toEqual([r]);
  });

  it("saves ticks and comments per item, null clears", () => {
    const { s, seen } = make();
    const r = s.create(input());
    s.mark(r.id, "i1", { ok: true });
    const both = s.mark(r.id, "i1", { comment: "nice" });
    expect(both.items[0]).toMatchObject({ ok: true, comment: "nice" });
    const cleared = s.mark(r.id, "i1", { comment: null, ok: null });
    expect(cleared.items[0].comment).toBeUndefined();
    expect(cleared.items[0].ok).toBeUndefined();
    expect(s.get(r.id)!.items[0]).toEqual({ id: "i1", title: "Cache", evidence: [] });
    expect(seen).toHaveLength(4);
    expect(() => s.mark(r.id, "nope", { ok: true })).toThrow();
  });

  it("an answered review takes no marks and is no longer the open one", () => {
    const { s } = make();
    const r = s.create(input());
    const a = s.answer(r.id, "accepted", { by: "user", note: "fine" });
    expect(a).toMatchObject({ status: "accepted", by: "user", note: "fine" });
    expect(a.answeredAt).toBeTruthy();
    expect(s.open("t1")).toBeUndefined();
    expect(() => s.mark(r.id, "i1", { ok: true })).toThrow(expect.objectContaining({ key: "review.closed", status: 409 }));
    expect(() => s.answer(r.id, "sent_back", { by: "user" })).toThrow(expect.objectContaining({ key: "review.closed" }));
  });

  it("lists a task's reviews oldest first; a replaced one gives way to the next", () => {
    const { s } = make();
    const a = s.create(input());
    const b = s.replace(a.id, input({ summary: "The agent's own" }));
    expect(s.get(a.id)!.status).toBe("replaced");
    expect(b.status).toBe("open");
    expect(s.open("t1")!.id).toBe(b.id);
    const c = s.create(input({ taskId: "t2" }));
    expect(s.forTask("t1").map((x) => x.id)).toEqual([a.id, b.id]);
    expect(s.forTask("t2").map((x) => x.id)).toEqual([c.id]);
  });

  it("is replicated", () => {
    expect(MAIN_TABLES.some((t) => t.name === "reviews")).toBe(true);
  });
});
