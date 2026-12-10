import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Task, UiEvent } from "@piomio/shared";
import { openDecisions } from "@piomio/shared/workflows";
import { contentFor } from "../content";
import { GATE_TASK_ID, gateJustReached } from "../projects";
import { makeWorld } from "../world";
import { DemoHub } from "./hub";
import { registerRoutes } from "./routes";

function demo() {
  const hub = new DemoHub(makeWorld(contentFor("en")));
  registerRoutes(hub, "not in the demo");
  const call = async (method: string, path: string, body?: unknown) => hub.handle(method, new URL(path, "http://demo"), body);
  const task = () => hub.flows.task(GATE_TASK_ID)!;
  return { hub, call, task };
}

describe("the demo hub's project task at its gate", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("stands at the gate with the coder's choice, what done means and the checks that ran ahead", () => {
    const { task } = demo();
    const f = task().flow!;
    expect(task().status).toBe("waiting_input");
    expect(f.stages[f.at].nodes[0].kind).toBe("gate");
    expect(f.jobs.you.status).toBe("waiting");
    expect(f.jobs.checks).toMatchObject({ status: "passed", ahead: true });
    expect(openDecisions(f)).toHaveLength(1);
    expect(openDecisions(f)[0].assume).toBe(openDecisions(f)[0].options?.[0]);
    expect(f.criteria?.map((c) => c.proof?.kind)).toEqual(["checked", "claimed"]);
    expect(f.criteria?.[0].proof?.command).toBeTruthy();
  });

  it("keeps the coder's pick, passes the gate and delivers up to the merge", async () => {
    const { hub, call, task } = demo();
    const seen: Task["status"][] = [];
    const heard = hub.emit.bind(hub);
    hub.emit = (e: UiEvent) => {
      if (e.type === "task.updated" && e.data.id === GATE_TASK_ID) seen.push(e.data.status);
      heard(e);
    };
    const notes = () => hub.world.messages[task().conversationId].filter((m) => m.role === "system").length;
    const before = notes();

    const kept = await call("POST", `/api/tasks/${GATE_TASK_ID}/decisions/d1`, {});
    expect(kept.status).toBe(200);
    expect(task().flow!.decisions![0]).toMatchObject({ outcome: "confirmed", answer: "With VAT" });
    expect(notes()).toBe(before + 1);
    // Still at the gate: a choice kept is not the gate passed.
    expect(task().status).toBe("waiting_input");

    const approved = await call("POST", `/api/tasks/${GATE_TASK_ID}/flow`, { action: "approve", node: "you" });
    expect(approved.status).toBe(200);
    const f = task().flow!;
    expect(f.jobs.you.status).toBe("passed");
    // What ran ahead counts at once; before delivery the hub runs the checks of what done means again.
    expect(f.proving).toBe(true);
    expect(task().status).toBe("running");

    await vi.runAllTimersAsync();
    expect(task()).toMatchObject({ status: "done", result: "Merged as #42" });
    expect(f.at).toBe(f.stages.length);
    expect(f.proved).toBe(true);
    expect(f.pr?.number).toBe(42);
    expect(f.jobs.ship.steps?.map((s) => `${s.id}:${s.status}`)).toEqual(["commit:passed", "push:passed", "pr:passed", "merge:passed"]);
    expect(seen.at(-1)).toBe("done");
  });

  it("keeps the open choice as assumed when the gate is approved first", async () => {
    const { hub, call, task } = demo();
    const notes = () => hub.world.messages[task().conversationId].filter((m) => m.role === "system").length;
    const before = notes();
    await call("POST", `/api/tasks/${GATE_TASK_ID}/flow`, { action: "approve" });
    expect(task().flow!.decisions![0]).toMatchObject({ outcome: "confirmed", answer: "With VAT" });
    expect(notes()).toBe(before + 1);
    expect((await call("POST", `/api/tasks/${GATE_TASK_ID}/decisions/all`, {})).status).toBe(409);
    await vi.runAllTimersAsync();
    expect(task().status).toBe("done");
  });

  it("waits for the checks behind the gate when they are still running", async () => {
    const { hub, call, task } = demo();
    gateJustReached(hub.world.projects);
    expect(task().flow!.jobs.checks.status).toBe("running");
    await call("POST", `/api/tasks/${GATE_TASK_ID}/decisions/d1`, { answer: "with vat" });
    await call("POST", `/api/tasks/${GATE_TASK_ID}/flow`, { action: "approve" });
    await vi.runAllTimersAsync();
    expect(task().status).toBe("running");
    expect(task().flow!.jobs.ship).toBeUndefined();

    hub.flows.finish(GATE_TASK_ID, "checks", { summary: "ok" });
    await vi.runAllTimersAsync();
    expect(task().status).toBe("done");
  });

  it("refuses what the demo does not act out", async () => {
    const { call, task } = demo();
    expect((await call("POST", `/api/tasks/${GATE_TASK_ID}/decisions/d1`, { answer: "Without VAT" })).status).toBe(409);
    expect((await call("POST", `/api/tasks/${GATE_TASK_ID}/flow`, { action: "rework", note: "again" })).status).toBe(409);
    expect((await call("POST", "/api/tasks/task_signin/flow", { action: "approve" })).status).toBe(409);
    expect(openDecisions(task().flow)).toHaveLength(1);
    expect(task().flow!.jobs.you.status).toBe("waiting");
    expect(await call("GET", `/api/tasks/${GATE_TASK_ID}/reviews`)).toMatchObject({ status: 200, body: [] });
  });
});
