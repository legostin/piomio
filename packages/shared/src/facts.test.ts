import { describe, expect, it } from "vitest";
import type { CommitFacts, JobRun, WorkflowNode } from "./workflows.ts";
import { approvalHolds, freshness, globMatch, patchKey, progressed, PROTECTED_PATHS, samePatch, sameSha, SMALL_DELTA_LINES, touches, type TaskDelta } from "./facts.ts";

const A: CommitFacts = { ".": { sha: "a".repeat(40), patch: "p1" } };
const B: CommitFacts = { ".": { sha: "b".repeat(40), patch: "p2" } };
const B1: CommitFacts = { ".": { sha: "b".repeat(40), patch: "p1" } };
const passed = (facts?: CommitFacts): JobRun => ({ status: "passed", attempts: 1, ...(facts ? { facts } : {}) });
const apiOnly: TaskDelta = { files: [{ path: "api/x.ts", added: 3, deleted: 1, status: "M", inChange: true }] };

describe("globMatch", () => {
  it("matches globs the way a person writes them", () => {
    expect(globMatch("content/ru/**", "content/ru/a/b.md")).toBe(true);
    expect(globMatch("*.md", "docs/x.md")).toBe(true);
    expect(globMatch("web/**", "api/x.ts")).toBe(false);
    expect(globMatch(".github/**", ".github/workflows/ci.yml")).toBe(true);
    expect(globMatch("src/*.ts", "src/a/b.ts")).toBe(false);
    expect(globMatch("**/migrations/**", "db/migrations/001.sql")).toBe(true);
    expect(globMatch("package.json", "web/package.json")).toBe(true);
    expect(globMatch("a?.ts", "ab.ts")).toBe(true);
  });

  it("touches: no paths means any file counts", () => {
    expect(touches(undefined, ["x"])).toBe(true);
    expect(touches(["web/**"], ["api/x.ts"])).toBe(false);
    expect(touches(["web/**"], ["api/x.ts", "web/a.ts"])).toBe(true);
  });
});

describe("facts compare", () => {
  it("samePatch, sameSha, patchKey", () => {
    expect(samePatch(A, B1)).toBe(true);
    expect(samePatch(A, B)).toBe(false);
    expect(samePatch(undefined, A)).toBe(false);
    expect(samePatch(A, { ...A, web: { sha: "c", patch: "" } })).toBe(false);
    expect(sameSha(B, B1)).toBe(true);
    expect(sameSha(A, B1)).toBe(false);
    expect(patchKey({ web: { sha: "1", patch: "w" }, api: { sha: "2", patch: "a" } })).toBe("api:a|web:w");
    expect(patchKey(undefined)).toBe("");
  });
});

describe("freshness", () => {
  it("a job without facts, or a flow without facts, runs again", () => {
    expect(freshness({ id: "r", kind: "review" }, passed(), A)).toEqual({ do: "again" });
    expect(freshness({ id: "r", kind: "review" }, passed(A), undefined)).toEqual({ do: "again" });
  });

  it("an agent node that runs once is kept", () => {
    expect(freshness({ id: "t", kind: "agent", repeat: "once" }, passed(A), B)).toEqual({ do: "keep", why: "once" });
  });

  it("ship always runs again", () => {
    expect(freshness({ id: "s", kind: "ship" }, passed(A), A)).toEqual({ do: "again" });
  });

  it("run and an agent with no workspace are kept only on the same commit", () => {
    expect(freshness({ id: "m", kind: "run" }, passed(A), B1)).toEqual({ do: "again" });
    expect(freshness({ id: "m", kind: "run" }, passed(B), B1)).toEqual({ do: "keep", why: "same" });
    expect(freshness({ id: "d", kind: "agent" }, passed(A), B1)).toEqual({ do: "again" });
  });

  it("a review is kept on the same patch, by its paths, or checks the delta", () => {
    const n: WorkflowNode = { id: "r", kind: "review", paths: ["web/**"] };
    expect(freshness(n, passed(A), B1)).toEqual({ do: "keep", why: "same" });
    expect(freshness(n, passed(A), B, apiOnly)).toEqual({ do: "keep", why: "paths" });
    expect(freshness({ id: "r", kind: "review" }, passed(A), B, apiOnly)).toEqual({ do: "delta" });
    expect(freshness(n, passed(A), B)).toEqual({ do: "delta" });
    expect(freshness({ id: "a", kind: "agent", workspace: "read" }, passed(A), B, apiOnly)).toEqual({ do: "delta" });
  });

  it("a writer catches up instead", () => {
    expect(freshness({ id: "c", kind: "code" }, passed(A), B)).toEqual({ do: "catchUp" });
    expect(freshness({ id: "w", kind: "agent", workspace: "write" }, passed(A), B1)).toEqual({ do: "keep", why: "same" });
    expect(freshness({ id: "w", kind: "agent", workspace: "write", paths: ["docs/**"] }, passed(A), B, apiOnly)).toEqual({ do: "keep", why: "paths" });
  });

  it("a gate never keeps through freshness", () => {
    expect(freshness({ id: "g", kind: "gate" }, passed(A), A)).toEqual({ do: "again" });
  });
});

describe("approvalHolds", () => {
  const small = (over: Partial<TaskDelta["files"][number]> = {}): TaskDelta => ({ files: [{ path: "src/x.ts", added: 10, deleted: 2, status: "M", inChange: true, ...over }] });
  it("holds across a small fix of the same files", () => {
    expect(approvalHolds("small", A, B, small(), [])).toEqual({ holds: true, why: "small", lines: 12 });
  });
  it("asks again for a protected path, a big or new change, or a deletion", () => {
    expect(approvalHolds("small", A, B, small({ path: "pnpm-lock.yaml" }), [])).toMatchObject({ holds: false, why: "protected" });
    expect(approvalHolds("small", A, B, small({ path: "web/.github/workflows/ci.yml" }), [])).toMatchObject({ holds: false, why: "protected" });
    expect(approvalHolds("small", A, B, small({ path: "infra/main.tf" }), ["infra/**"])).toMatchObject({ holds: false, why: "protected" });
    expect(approvalHolds("small", A, B, small({ added: 39 }), [])).toEqual({ holds: false, why: "big", lines: 41 });
    expect(approvalHolds("small", A, B, small({ inChange: false }), [])).toMatchObject({ holds: false, why: "big" });
    expect(approvalHolds("small", A, B, small({ status: "D" }), [])).toMatchObject({ holds: false, why: "big" });
    expect(approvalHolds("small", A, B, undefined, [])).toMatchObject({ holds: false, why: "unknown" });
  });
  it("same patch holds unless never", () => {
    expect(approvalHolds("same", A, B1, undefined, [])).toMatchObject({ holds: true, why: "same" });
    expect(approvalHolds("same", A, B, small(), [])).toMatchObject({ holds: false, why: "big" });
    expect(approvalHolds("never", A, B1, undefined, [])).toMatchObject({ holds: false, why: "never" });
  });
  it("the built-in numbers", () => {
    expect(SMALL_DELTA_LINES).toBe(40);
    expect(PROTECTED_PATHS).toContain("package.json");
    expect(PROTECTED_PATHS).toContain("**/migrations/**");
  });
});

describe("progressed", () => {
  it("measures open notes and failure signatures", () => {
    expect(progressed({ status: "failed" }, { status: "passed" })).toBe(true);
    expect(progressed({ status: "failed", open: ["n1", "n2"] }, { status: "failed", open: ["n2"] })).toBe(true);
    expect(progressed({ status: "failed", open: ["n1"] }, { status: "failed", open: ["n1"] })).toBe(false);
    expect(progressed({ status: "failed", open: ["n1"] }, { status: "failed", open: ["n1", "n3"] })).toBe(false);
    expect(progressed({ status: "failed", open: ["n1", "n2"] }, { status: "failed", open: ["n3"] })).toBe(false);
    expect(progressed({ status: "failed", sig: "a" }, { status: "failed", sig: "a" })).toBe(false);
    expect(progressed({ status: "failed", sig: "a" }, { status: "failed", sig: "b" })).toBe(true);
    expect(progressed({ status: "failed" }, { status: "failed" })).toBe(false);
  });
});
