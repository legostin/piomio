import { describe, expect, it } from "vitest";
import type { Review, ReviewItem } from "@piomio/shared";
import { answeredLine, commentToSave, evidenceChip, nextItem, pendingSaves, reviewKey } from "./review";

const items: ReviewItem[] = ["i1", "i2", "i3"].map((id) => ({ id, title: id, evidence: [] }));
const key = (k: string, o: { meta?: boolean; ctrl?: boolean; target?: unknown } = {}) => ({ key: k, metaKey: !!o.meta, ctrlKey: !!o.ctrl, target: o.target ?? null }) as unknown as KeyboardEvent;

describe("moving between items", () => {
  it("goes down and up and stops at the ends", () => {
    expect(nextItem(items, undefined, 1)).toBe("i1");
    expect(nextItem(items, "i1", 1)).toBe("i2");
    expect(nextItem(items, "i3", 1)).toBe("i3");
    expect(nextItem(items, "i1", -1)).toBe("i1");
    expect(nextItem(items, "i3", -1)).toBe("i2");
    expect(nextItem([], undefined, 1)).toBeUndefined();
  });
});

describe("the page's keys", () => {
  it("maps j/↓, k/↑, x, c and ⌘⏎ / Ctrl⏎", () => {
    expect(reviewKey(key("j"))).toBe("next");
    expect(reviewKey(key("ArrowDown"))).toBe("next");
    expect(reviewKey(key("k"))).toBe("prev");
    expect(reviewKey(key("ArrowUp"))).toBe("prev");
    expect(reviewKey(key("x"))).toBe("tick");
    expect(reviewKey(key("c"))).toBe("comment");
    expect(reviewKey(key("Enter", { meta: true }))).toBe("send");
    expect(reviewKey(key("Enter", { ctrl: true }))).toBe("send");
    expect(reviewKey(key("Enter"))).toBeUndefined();
    expect(reviewKey(key("q"))).toBeUndefined();
  });
  it("letters typed in a comment are the comment's; ⌘⏎ there still sends", () => {
    const textarea = { tagName: "TEXTAREA" };
    expect(reviewKey(key("x", { target: textarea }))).toBeUndefined();
    expect(reviewKey(key("j", { target: { tagName: "INPUT" } }))).toBeUndefined();
    expect(reviewKey(key("Enter", { meta: true, target: textarea }))).toBe("send");
  });
});

describe("evidence chips", () => {
  it("say what each reference shows", () => {
    expect(evidenceChip({ kind: "diff", repo: "web", path: "src/a.ts" }).label).toContain("web/src/a.ts");
    expect(evidenceChip({ kind: "run", nodeId: "test" }).label).toContain("test");
    expect(evidenceChip({ kind: "link", url: "https://example.com/x", label: "Spec" }).label).toBe("Spec");
    expect(evidenceChip({ kind: "link", url: "https://example.com/x" }).label).toBe("example.com");
    for (const e of [{ kind: "commits" }, { kind: "ci" }, { kind: "pr" }, { kind: "note", text: "n" }, { kind: "attachment", id: "a/b.md" }, { kind: "file", path: "f.ts" }] as const) expect(evidenceChip(e).icon).toBeTruthy();
  });
});

describe("how an answered review says it was answered", () => {
  const r = (status: Review["status"], by?: string) => ({ status, ...(by ? { by } : {}) }) as Review;
  it("names who answered it", () => {
    expect(answeredLine(r("accepted", "user"))).toBe("Accepted by you");
    expect(answeredLine(r("sent_back", "agent:assistant"), () => "Ada")).toBe("Sent back by Ada");
    expect(answeredLine(r("replaced"))).toBe("Replaced by the agent's own review");
    expect(answeredLine(r("closed", "user"))).toBe("Closed without an answer");
    expect(answeredLine(r("superseded", "hub"))).toBe("No longer current: the work went on with another page, so this one takes no answer.");
    expect(answeredLine(r("open"))).toBeUndefined();
  });
});

describe("what the comment box saves", () => {
  it("saves only what was typed here, so another device's comment is not wiped by an untouched box", () => {
    expect(commentToSave("", false, "fix cache")).toBeUndefined();
    expect(commentToSave("mine", true, "fix cache")).toBe("mine");
    expect(commentToSave("  ", true, "fix cache")).toBeNull();
    expect(commentToSave("same", true, "same")).toBeUndefined();
    expect(commentToSave("", true, undefined)).toBeUndefined();
  });
});

describe("saves on their way when the review is sent", () => {
  it("waits for a save already started (by leaving the comment box) before the answer goes", async () => {
    const saves = pendingSaves();
    const order: string[] = [];
    let finish!: () => void;
    void saves.track(new Promise<void>((done) => (finish = done)).then(() => order.push("saved")));
    const sent = saves.settled().then(() => order.push("sent"));
    await Promise.resolve();
    expect(order).toEqual([]);
    finish();
    await sent;
    expect(order).toEqual(["saved", "sent"]);
  });

  it("a failed save does not hold the answer back", async () => {
    const saves = pendingSaves();
    void saves.track(Promise.reject(new Error("closed"))).catch(() => undefined);
    await expect(saves.settled()).resolves.toBeUndefined();
  });
});
