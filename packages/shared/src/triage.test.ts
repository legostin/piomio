import { describe, expect, it } from "vitest";
import { classify, type FailureFacts } from "./triage.ts";

const f = (o: Partial<FailureFacts> & Pick<FailureFacts, "kind">): FailureFacts => ({ passedSamePatch: false, knownFlaky: false, ...o });

describe("classify", () => {
  it("a reviewer's changes or fail is a defect, whatever the words", () => {
    expect(classify(f({ kind: "review", verdict: "changes", log: "EPERM somewhere" }))).toBe("defect");
    expect(classify(f({ kind: "agent", verdict: "fail" }))).toBe("defect");
  });

  it("a broken brain turn is the computer's", () => {
    expect(classify(f({ kind: "review", brainError: true }))).toBe("environment");
  });

  it("a PR that cannot merge is a conflict", () => {
    expect(classify(f({ kind: "ship", step: "merge", summary: "PR #9 is not mergeable: the merge commit cannot be cleanly created" }))).toBe("conflict");
    expect(classify(f({ kind: "ship", step: "merge", log: "CONFLICT (content): Merge conflict in src/a.ts" }))).toBe("conflict");
    expect(classify(f({ kind: "ship", step: "pr", summary: "the branch has conflicts that must be resolved" }))).toBe("conflict");
  });

  it("not mergeable at the CI step is no conflict", () => {
    expect(classify(f({ kind: "ship", step: "ci", summary: "not mergeable", checks: [{ name: "test", bucket: "fail" }], log: "FAIL src/a.test.ts" }))).not.toBe("conflict");
  });

  it("a sandbox violation in a run is the computer's", () => {
    expect(classify(f({ kind: "run", violations: 1, log: "pnpm install\n ERR_PNPM_EPERM  EPERM: operation not permitted, mkdir '/private/tmp/pnpm-store'" }))).toBe("environment");
    expect(classify(f({ kind: "run", violations: 2, log: "anything" }))).toBe("environment");
  });

  it("environment words are the computer's", () => {
    expect(classify(f({ kind: "run", log: "Error: EPERM: operation not permitted, open '/x'" }))).toBe("environment");
    expect(classify(f({ kind: "run", log: "ENOSPC: no space left on device" }))).toBe("environment");
    expect(classify(f({ kind: "run", log: "sh: pnpm: command not found" }))).toBe("environment");
    expect(classify(f({ kind: "run", log: "Error: spawn uv ENOENT" }))).toBe("environment");
    expect(classify(f({ kind: "run", log: "fatal: unable to access: Could not resolve host: github.com" }))).toBe("environment");
    expect(classify(f({ kind: "ship", step: "pr", summary: "To get started with GitHub CLI, please run: gh auth login" }))).toBe("environment");
  });

  it("CI that was only cancelled, or says nothing, is the computer's", () => {
    expect(classify(f({ kind: "ship", step: "ci", checks: [{ name: "a", bucket: "cancel" }, { name: "b", bucket: "pass" }], log: "x" }))).toBe("environment");
    expect(classify(f({ kind: "ship", step: "ci", checks: [{ name: "a", bucket: "fail" }], log: "" }))).toBe("environment");
  });

  it("red on a patch it passed on, or a known flaky check, is a flake", () => {
    expect(classify(f({ kind: "run", log: "FAIL src/a.test.ts\n  expected 2 to be 3", passedSamePatch: true }))).toBe("flake");
    expect(classify(f({ kind: "ship", step: "ci", checks: [{ name: "e2e", bucket: "fail" }], log: "timeout in e2e", knownFlaky: true }))).toBe("flake");
  });

  it("red on new work is a defect at once", () => {
    expect(classify(f({ kind: "run", log: "FAIL src/a.test.ts\n  expected 2 to be 3" }))).toBe("defect");
    expect(classify(f({ kind: "run", log: " ERR_PNPM_FETCH_404  GET https://registry.npmjs.org/nope: Not Found - 404" }))).toBe("defect");
    expect(classify(f({ kind: "ship", step: "ci", checks: [{ name: "test", bucket: "fail" }], log: "FAIL src/a.test.ts" }))).toBe("defect");
  });

  it("EPERM in a run whose code is red is still the computer's", () => {
    expect(classify(f({ kind: "run", log: "FAIL src/a.test.ts\nError: EPERM: operation not permitted, mkdir '/private/tmp/x'" }))).toBe("environment");
  });
});
