import { describe, expect, it } from "vitest";
import { childEnv } from "../src/proc.ts";

describe("environment for CLI children", () => {
  it("a hub started inside a Claude Code session does not hand that session's markers to the agents' CLIs", () => {
    const env = childEnv(
      {
        PATH: "/usr/bin",
        HOME: "/Users/p",
        CLAUDECODE: "1",
        CLAUDE_CODE_ENTRYPOINT: "claude-desktop",
        CLAUDE_CODE_CHILD_SESSION: "1",
        CLAUDE_CODE_SESSION_ID: "s",
        CLAUDE_CODE_ACCOUNT_UUID: "a",
        CLAUDE_AGENT_SDK_VERSION: "0.1",
        CLAUDE_PID: "42",
        CLAUDE_EFFORT: "high",
        ANTHROPIC_BASE_URL: "http://127.0.0.1:1234",
      },
      { DISABLE_TELEMETRY: "1" },
    );
    expect(env).toEqual({ PATH: "/usr/bin", HOME: "/Users/p", DISABLE_TELEMETRY: "1" });
  });

  it("outside a Claude Code session the person's own Claude settings stay", () => {
    const base = { PATH: "/usr/bin", CLAUDE_CODE_USE_BEDROCK: "1", ANTHROPIC_BASE_URL: "https://proxy.example.com" };
    expect(childEnv(base, {})).toEqual(base);
  });

  it("hub settings never reach a CLI; what the brain sets wins", () => {
    expect(childEnv({ PIOMIO_SECRET: "x", A: "1" }, { A: "2", B: undefined })).toEqual({ A: "2" });
  });
});
