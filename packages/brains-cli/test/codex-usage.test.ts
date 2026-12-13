import { describe, expect, it } from "vitest";
import { CodexAppParser } from "../src/codex-app.ts";

// TokenUsageBreakdown as codex-cli 0.153.4's app-server types give it; inputTokens includes cachedInputTokens,
// as Codex's own session logs show (cached_input_tokens <= input_tokens, total = input + output).
const call = (input: number, cached: number, output: number, total: number) => ({
  threadId: "th",
  turnId: "t1",
  tokenUsage: {
    last: { totalTokens: input + output, inputTokens: input, cachedInputTokens: cached, cacheWriteInputTokens: 0, outputTokens: output, reasoningOutputTokens: 0 },
    total: { totalTokens: total, inputTokens: 0, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 },
    modelContextWindow: null,
  },
});

describe("Codex app-server usage", () => {
  it("reports the cached part of the input apart, so it is priced as a cache read", () => {
    const p = new CodexAppParser();
    p.push("thread/tokenUsage/updated", call(100_000, 99_000, 300, 100_300));
    p.push("thread/tokenUsage/updated", call(101_000, 100_000, 200, 201_500));
    expect(p.push("turn/completed", { turn: { id: "t1", status: "completed" } })).toEqual([
      { type: "usage", inputTokens: 201_000, outputTokens: 500, cacheReadTokens: 199_000, cacheWriteTokens: 0 },
    ]);
  });

  it("counts a model call once when Codex repeats the same usage", () => {
    const p = new CodexAppParser();
    p.push("thread/tokenUsage/updated", call(1000, 800, 10, 1010));
    p.push("thread/tokenUsage/updated", call(1000, 800, 10, 1010));
    expect(p.push("turn/completed", { turn: { id: "t1" } })).toEqual([{ type: "usage", inputTokens: 1000, outputTokens: 10, cacheReadTokens: 800, cacheWriteTokens: 0 }]);
  });
});
