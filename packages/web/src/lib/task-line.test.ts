import { describe, expect, it } from "vitest";
import type { Task } from "@piomio/shared";
import { lineTask } from "./task-line";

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
