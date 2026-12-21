import { describe, expect, it } from "vitest";
import { agentTaskGroup, agentTaskMark, agentTasks, groupAgentTasks, type AgentTask } from "./agent-tasks";

const task = (id: string, o: Partial<AgentTask> = {}): AgentTask => ({ id, agentId: "pio", status: "running", updatedAt: "2026-12-21T10:00:00.000Z", ...o });

describe("agentTasks", () => {
  it("lists what the agent does itself and what it handed out from its dialog", () => {
    const all = [task("own"), task("handed", { agentId: "ada", parentConversationId: "c_pio" }), task("other", { agentId: "ada", parentConversationId: "c_ada" })];
    expect(agentTasks(all, "pio", "c_pio").map((x) => x.id)).toEqual(["own", "handed"]);
  });

  it("lists what one of its tasks started for a teammate", () => {
    const all = [task("own"), task("child", { agentId: "leo", parentTaskId: "own" }), task("stranger", { agentId: "leo", parentTaskId: "elsewhere" })];
    expect(agentTasks(all, "pio", "c_pio").map((x) => x.id)).toEqual(["own", "child"]);
  });

  it("leaves out errands, teammate threads, workflow steps, channel runs and sessions on its goals", () => {
    const all = [
      task("errand", { kind: "errand" }),
      task("thread", { kind: "message" }),
      task("step", { kind: "stage" }),
      task("gather", { feedId: "feed_1" }),
      task("goal-session", { goalId: "goal_1" }),
      task("long-goal", { kind: "goal" }),
    ];
    expect(agentTasks(all, "pio", "c_pio").map((x) => x.id)).toEqual(["long-goal"]);
  });

  it("matches no dialog when the agent has none yet", () => {
    expect(agentTasks([task("loose", { agentId: "ada" })], "pio", undefined)).toEqual([]);
  });
});

describe("groupAgentTasks", () => {
  it("puts each state in its group", () => {
    expect(["waiting_input", "waiting_approval", "paused", "interrupted"].map(agentTaskGroup)).toEqual(["needsYou", "needsYou", "needsYou", "needsYou"]);
    expect(["running", "queued", "done", "failed", "cancelled"].map(agentTaskGroup)).toEqual(["working", "queued", "over", "over", "over"]);
  });

  it("orders a group by the latest change", () => {
    const g = groupAgentTasks([task("old", { updatedAt: "2026-12-20T10:00:00.000Z" }), task("new"), task("done", { status: "done" })]);
    expect(g.working.map((x) => x.id)).toEqual(["new", "old"]);
    expect(g.over.map((x) => x.id)).toEqual(["done"]);
  });
});

describe("agentTaskMark", () => {
  it("counts what is open and says what goes on", () => {
    expect(agentTaskMark([task("a"), task("b", { status: "waiting_input" }), task("c", { status: "done" })])).toEqual({ open: 2, working: true, needsYou: true });
  });

  it("is quiet when everything is over", () => {
    expect(agentTaskMark([task("c", { status: "failed" })])).toEqual({ open: 0, working: false, needsYou: false });
  });
});
