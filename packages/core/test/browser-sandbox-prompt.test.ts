import { describe, expect, it } from "vitest";
import { buildSystemPrompt, type PromptContext } from "../src/prompt.ts";

// A browser cannot start inside a CLI brain's macOS sandbox (Seatbelt denies the Mach port Chromium registers). A Codex
// reviewer reported every E2E test as impossible instead of asking to run them outside the sandbox (2026-12-13).
const agent = { id: "dev", name: "Dev", description: "", brains: [], initiative: 1 as const, tools: ["*"], skills: [], policyProfile: "default", budget: { backgroundRunsPerDay: 1 }, prompt: "", source: "user" } as PromptContext["agent"];
const base: PromptContext = { agent, timezone: "UTC", language: "en", consoleUrl: "http://x", background: false, skills: [], nativeSkills: true, appended: [] };
const NOTE = "No browser starts inside your sandbox on this Mac";

describe("browsers and the sandbox in the prompt", () => {
  it("tells a sandboxed brain on a Mac how browser tests run: Claude Code outside the sandbox, Codex not at all", () => {
    const p = buildSystemPrompt({ ...base, platform: "darwin" });
    expect(p).toContain(NOTE);
    expect(p).toContain("Permission denied (1100)");
    expect(p).toContain("dangerouslyDisableSandbox: true");
    // An escalated Codex command still runs in its Seatbelt sandbox (Codex 0.177): asking for it only wastes a review.
    expect(p).toMatch(/Codex cannot: a command it runs with `sandbox_permissions: "require_escalated"` still runs in its macOS sandbox/);
    expect(p).toContain("never count them as passed");
  });

  it("says nothing of it off macOS, on another computer, or with no limits", () => {
    expect(buildSystemPrompt({ ...base, platform: "linux" })).not.toContain(NOTE);
    expect(buildSystemPrompt({ ...base, platform: "darwin", machine: { name: "PC", local: false } })).not.toContain(NOTE);
    expect(buildSystemPrompt({ ...base, platform: "darwin", agent: { ...agent, policyProfile: "unrestricted" } })).not.toContain(NOTE);
  });
});
