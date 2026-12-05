import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentDef } from "@piomio/shared";

const { put, toast, refreshAgents } = vi.hoisted(() => ({ put: vi.fn(), toast: vi.fn(), refreshAgents: vi.fn() }));
vi.mock("../lib/api", () => ({ api: { put }, errorText: (e: unknown) => (e instanceof Error ? e.message : String(e)) }));
vi.mock("./toast", () => ({ toast }));
vi.mock("./app", async () => {
  const { createStore } = await import("../lib/store");
  return { agents: createStore<AgentDef[] | null>(null), refreshAgents };
});

import { agents } from "./app";
import { saveAgent } from "./agentSave";

const leo = { id: "leo", name: "Leo", initiative: 1, budget: { backgroundRunsPerDay: 30 }, codeMode: "first" } as unknown as AgentDef;
const mia = { id: "mia", name: "Mia", initiative: 0 } as unknown as AgentDef;

beforeEach(() => {
  vi.clearAllMocks();
  agents.set([leo, mia]);
  refreshAgents.mockImplementation(async () => agents.set([leo, mia]));
});

describe("saving an agent's setting", () => {
  it("shows the change at once and keeps it when the hub takes it", async () => {
    put.mockResolvedValue({});
    const done = saveAgent("leo", { initiative: 2 });
    expect(agents.get()![0].initiative).toBe(2);
    expect(agents.get()![1]).toBe(mia);
    expect(await done).toBe(true);
    expect(put).toHaveBeenCalledWith("/api/agents/leo", { initiative: 2 });
    expect(toast).not.toHaveBeenCalled();
  });

  it("a save the hub refuses puts the old value back, says why, and answers false", async () => {
    put.mockRejectedValue(new Error("Not in the demo"));
    expect(await saveAgent("leo", { name: "Leon" })).toBe(false);
    expect(refreshAgents).toHaveBeenCalled();
    expect(agents.get()![0].name).toBe("Leo");
    expect(toast).toHaveBeenCalledWith("Not in the demo", "error");
  });

  it("a save that fails while the hub cannot be asked puts back what it changed, and only that", async () => {
    put.mockRejectedValue(new Error("Failed to fetch"));
    refreshAgents.mockRejectedValue(new Error("Failed to fetch"));
    const done = saveAgent("leo", { name: "Leon", model: null, thinking: {} });
    agents.set((list) => list!.map((a) => (a.id === "leo" ? { ...a, initiative: 2 } : a)));
    expect(await done).toBe(false);
    expect(agents.get()![0]).toEqual({ ...leo, initiative: 2 });
    expect(toast).toHaveBeenCalledWith("Failed to fetch", "error");
  });

  it("what was taken away comes back too when the save fails", async () => {
    put.mockRejectedValue(new Error("Failed to fetch"));
    refreshAgents.mockRejectedValue(new Error("Failed to fetch"));
    const old = { ...leo, model: "opus", thinking: { chat: { preset: "deep" } } } as unknown as AgentDef;
    agents.set([old, mia]);
    expect(await saveAgent("leo", { model: null, thinking: {}, codeMode: "off" })).toBe(false);
    expect(agents.get()![0]).toEqual(old);
  });

  it("an agent that is gone is not sent: the hub would make it anew from the patch", async () => {
    expect(await saveAgent("ghost", { name: "Ghost" })).toBe(false);
    expect(put).not.toHaveBeenCalled();
    expect(agents.get()).toEqual([leo, mia]);
  });

  it("the old model is taken away in the store as on the hub, and code mode off means none", async () => {
    put.mockResolvedValue({});
    agents.set([{ ...leo, model: "opus" }, mia]);
    await saveAgent("leo", { model: null });
    expect("model" in agents.get()![0]).toBe(false);
    expect(put).toHaveBeenCalledWith("/api/agents/leo", { model: null });
    await saveAgent("leo", { codeMode: "off" });
    expect(agents.get()![0].codeMode).toBeUndefined();
  });
});
