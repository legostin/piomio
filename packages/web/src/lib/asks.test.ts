import { describe, expect, it } from "vitest";
import { askView } from "./asks";

describe("a question card about a conversation", () => {
  it("offers Research and Not needed while it waits", () => {
    expect(askView({ id: "q_1", status: "pending" })).toEqual({ buttons: true });
  });

  it("says how it went once answered, with the research task", () => {
    expect(askView({ id: "q_1", status: "researching", taskId: "task_9" })).toEqual({ buttons: false, label: "asks.researching", taskId: "task_9" });
    expect(askView({ id: "q_1", status: "dismissed" })).toEqual({ buttons: false, label: "asks.dismissed" });
    expect(askView({ id: "q_1", status: "answered" })).toEqual({ buttons: false, label: "asks.answered" });
    expect(askView({ id: "q_1", status: "closed" })).toEqual({ buttons: false, label: "asks.closed" });
  });
});
