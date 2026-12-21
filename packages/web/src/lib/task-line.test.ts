import { describe, expect, it } from "vitest";
import type { Task } from "@piomio/shared";
import { lineTask, withChange } from "./task-line";

const task = (id: string, title = id): Task => ({ id, title }) as Task;

describe("a chat's task line", () => {
  it("takes its task from the loaded list", () => {
    expect(lineTask([task("t_1"), task("t_2")], new Map(), "t_2")).toEqual({ task: task("t_2"), fetch: false });
  });

  it("waits for the list before it asks for anything", () => {
    expect(lineTask(null, new Map(), "t_old")).toEqual({ fetch: false });
  });

  it("reads an older task by itself when the list does not have it", () => {
    expect(lineTask([task("t_1")], new Map(), "t_old")).toEqual({ fetch: true });
    expect(lineTask([task("t_1")], new Map([["t_old", task("t_old")]]), "t_old")).toEqual({ task: task("t_old"), fetch: false });
  });

  it("prefers the list's copy, which the hub's events keep current", () => {
    expect(lineTask([task("t_old", "Now")], new Map([["t_old", task("t_old", "Then")]]), "t_old").task?.title).toBe("Now");
  });
});

describe("a task read for a line, when it changes", () => {
  const at = (id: string, title: string, updatedAt: string): Task => ({ id, title, updatedAt }) as Task;

  it("takes the newer state of a task it holds (a workflow step's task is never in the list)", () => {
    const older = new Map([["t_step", at("t_step", "running", "2026-12-21T10:00:00.000Z")]]);
    expect(withChange(older, at("t_step", "done", "2026-12-21T10:05:00.000Z")).get("t_step")?.title).toBe("done");
  });

  it("keeps what it has when the change is the older one", () => {
    const older = new Map([["t_step", at("t_step", "done", "2026-12-21T10:05:00.000Z")]]);
    expect(withChange(older, at("t_step", "running", "2026-12-21T10:00:00.000Z"))).toBe(older);
  });

  it("leaves out a task no line asked for", () => {
    const older = new Map<string, Task>();
    expect(withChange(older, at("t_other", "x", "2026-12-21T10:00:00.000Z"))).toBe(older);
  });
});
