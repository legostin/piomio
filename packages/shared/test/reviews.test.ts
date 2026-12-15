// The review contract (reviews.ts): what an agent hands in is checked and cut, items carry the previous round's comment
// and answer, and a send-back is one structured text for the agent.
import { describe, expect, it } from "vitest";
import { canSendBack, carryPrev, cleanReviewInput, currentReviewOf, REVIEW_LIMITS, reviewCounts, reviewIsCurrent, sendBackText, type Review, type ReviewInput } from "../src/reviews.ts";

const review = (items: Review["items"], o: Partial<Review> = {}): Review => ({ id: "rv_1", taskId: "t1", round: 0, summary: "Did it", items, status: "open", createdAt: "2026-12-09T00:00:00.000Z", ...o });

describe("cleanReviewInput", () => {
  it("keeps a valid input", () => {
    const ok = cleanReviewInput({ summary: "Changed the cache", doubts: "Not sure about TTL", items: [{ title: "Cache", detail: "Now 5 min", evidence: [{ kind: "diff", repo: "web", path: "src/cache.ts" }, { kind: "note", text: "see above" }] }], answers: [{ itemId: "i1", text: "done" }] });
    expect(ok).toEqual({ summary: "Changed the cache", doubts: "Not sure about TTL", items: [{ title: "Cache", detail: "Now 5 min", evidence: [{ kind: "diff", repo: "web", path: "src/cache.ts" }, { kind: "note", text: "see above" }] }], answers: [{ itemId: "i1", text: "done" }] });
  });

  it("refuses an empty summary, no items, too many items", () => {
    expect(cleanReviewInput({ summary: " ", items: [{ title: "A" }] })).toEqual({ error: "summary is required" });
    expect(cleanReviewInput({ summary: "S", items: [] })).toEqual({ error: "give at least one item" });
    expect(cleanReviewInput(null)).toEqual({ error: "summary is required" });
    const many = Array.from({ length: REVIEW_LIMITS.items + 1 }, (_, i) => ({ title: `T${i}` }));
    expect("error" in cleanReviewInput({ summary: "S", items: many })).toBe(true);
  });

  it("cuts long titles and details, drops unknown and extra evidence and non-web links", () => {
    const evidence = [
      { kind: "mystery" },
      { kind: "link", url: "javascript:alert(1)" },
      { kind: "link", url: "https://example.com/a", label: "A" },
      ...Array.from({ length: 10 }, (_, i) => ({ kind: "note", text: `n${i}` })),
    ];
    const r = cleanReviewInput({ summary: "S", items: [{ title: "x".repeat(300), detail: "y".repeat(5000), evidence }] }) as ReviewInput;
    expect(r.items[0].title).toHaveLength(REVIEW_LIMITS.title);
    expect(r.items[0].detail).toHaveLength(REVIEW_LIMITS.detail);
    expect(r.items[0].evidence).toHaveLength(REVIEW_LIMITS.evidence);
    expect(r.items[0].evidence![0]).toEqual({ kind: "link", url: "https://example.com/a", label: "A" });
    expect(r.items[0].evidence!.some((e) => e.kind === ("mystery" as never))).toBe(false);
  });
});

describe("carryPrev", () => {
  const prev = review([
    { id: "i1", title: "Cache TTL", evidence: [], comment: "use the cache" },
    { id: "i2", title: "Logging", evidence: [], comment: "less noise" },
    { id: "i3", title: "Docs", evidence: [] },
  ]);

  it("carries the comment and the answer by `was`, by title, and gives fresh ids", () => {
    const items = carryPrev(
      [
        { title: "Something new", was: "i2" },
        { title: "  cache ttl " },
        { title: "Docs" },
        { title: "Unrelated" },
      ],
      prev,
      [{ itemId: "i2", text: "quieter now" }],
    );
    expect(items.map((x) => x.id)).toEqual(["i1", "i2", "i3", "i4"]);
    expect(items[0].prev).toEqual({ comment: "less noise", answer: "quieter now" });
    expect(items[1].prev).toEqual({ comment: "use the cache" });
    expect(items[2].prev).toBeUndefined();
    expect(items[3].prev).toBeUndefined();
    expect(items[0].evidence).toEqual([]);
  });

  it("without a previous review nothing carries", () => {
    expect(carryPrev([{ title: "A", evidence: [{ kind: "note", text: "n" }] }], undefined, undefined)).toEqual([{ id: "i1", title: "A", evidence: [{ kind: "note", text: "n" }] }]);
  });
});

describe("marks", () => {
  it("counts unticked items and comments", () => {
    expect(reviewCounts({ items: [{ id: "a", title: "A", evidence: [], ok: true }, { id: "b", title: "B", evidence: [], ok: false, comment: "x" }, { id: "c", title: "C", evidence: [] }] })).toEqual({ unticked: 2, comments: 1 });
  });

  it("can send back with an unticked item or a note, not with ticked items and their comments alone", () => {
    const ticked = [{ id: "a", title: "A", evidence: [], ok: true, comment: "nice" }];
    expect(canSendBack({ items: ticked })).toBe(false);
    expect(canSendBack({ items: ticked }, "  ")).toBe(false);
    expect(canSendBack({ items: ticked }, "rename X")).toBe(true);
    expect(canSendBack({ items: [...ticked, { id: "b", title: "B", evidence: [] }] })).toBe(true);
  });
});

describe("sendBackText", () => {
  it("lists what was not accepted, with comments and evidence, then the note on the whole", () => {
    const r = review(
      [
        { id: "i1", title: "A", evidence: [], ok: true },
        { id: "i2", title: "B", evidence: [{ kind: "diff", repo: "web", path: "src/cache.ts" }], comment: "use the cache" },
        { id: "i3", title: "C", evidence: [], ok: true, comment: "nice" },
        { id: "i4", title: "D", evidence: [{ kind: "run", nodeId: "test" }, { kind: "ci" }] },
      ],
      { note: "also rename X" },
    );
    expect(sendBackText(r)).toBe(
      [
        "The person checked your work and sent it back. Change what each item says, then end your turn; on the next review answer each comment (review_submit answers).",
        "",
        "- B (item i2): use the cache",
        "  evidence: diff web/src/cache.ts",
        "- D (item i4): not accepted, no comment",
        "  evidence: run test; ci",
        "",
        "On the whole: also rename X",
      ].join("\n"),
    );
  });

  it("a note alone", () => {
    expect(sendBackText(review([{ id: "i1", title: "A", evidence: [], ok: true }], { note: "rename X" }))).toBe(
      ["The person checked your work and sent it back. Change what each item says, then end your turn; on the next review answer each comment (review_submit answers).", "", "On the whole: rename X"].join("\n"),
    );
  });
});

describe("which open review is current", () => {
  const jobs = (you: Record<string, unknown>) => ({ you: { attempts: 1, ...you } }) as never;
  it("a gate's page is current only while the gate waits and points at it", () => {
    expect(reviewIsCurrent({ jobs: jobs({ status: "waiting", reviewId: "rv_a" }) }, { id: "rv_a", nodeId: "you" })).toBe(true);
    expect(reviewIsCurrent({ jobs: jobs({ status: "waiting", reviewId: "rv_b" }) }, { id: "rv_a", nodeId: "you" })).toBe(false);
    expect(reviewIsCurrent({ jobs: jobs({ status: "passed", reviewId: "rv_a" }) }, { id: "rv_a", nodeId: "you" })).toBe(false);
    expect(reviewIsCurrent(undefined, { id: "rv_a", nodeId: "you" })).toBe(false);
    expect(currentReviewOf({ jobs: jobs({ status: "passed", reviewId: "rv_b" }) }, { id: "rv_a", nodeId: "you" })).toBe("rv_b");
    expect(currentReviewOf({ jobs: jobs({ status: "waiting", reviewId: "rv_a" }) }, { id: "rv_a", nodeId: "you" })).toBeUndefined();
  });
  it("an end review is current while the task's end points at it", () => {
    expect(reviewIsCurrent({ jobs: {}, endReview: { required: true, reviewId: "rv_e" } }, { id: "rv_e" })).toBe(true);
    expect(reviewIsCurrent({ jobs: {}, endReview: { required: true, reviewId: "rv_f" } }, { id: "rv_e" })).toBe(false);
    expect(currentReviewOf({ jobs: {}, endReview: { required: true, reviewId: "rv_f" } }, { id: "rv_e" })).toBe("rv_f");
  });
});
