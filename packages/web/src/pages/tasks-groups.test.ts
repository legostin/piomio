import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Task } from "@piomio/shared";
import { t } from "../i18n";
import { tasks } from "../state/app";
import { projects } from "../state/projects";
import { TasksPage } from "./Tasks";

vi.mock("../lib/native", () => ({ native: null }));
vi.mock("../state/app", async () => {
  const { createStore } = await import("../lib/store");
  return { tasks: createStore(null), agents: createStore([{ id: "leo", name: "Leo" }]), session: createStore(null), refreshTasks: async () => {}, ensureAgents() {} };
});
vi.mock("../state/projects", async () => {
  const { createStore } = await import("../lib/store");
  return { projects: createStore([]), ensureProjects() {} };
});
vi.mock("../state/ask", () => ({ askInChat: async () => {}, useAsk: () => () => {} }));
vi.mock("../state/taskActions", () => ({ deleteTasks: async () => ({ deleted: [], kept: [] }) }));
vi.mock("../state/toast", () => ({ toast() {} }));
vi.mock("wouter", () => ({ Link: ({ children, href }: any) => createElement("a", { href }, children), useLocation: () => ["/", () => {}], useSearch: () => "" }));

const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
const task = (id: string, status: Task["status"], days: number, more: Partial<Task> = {}): Task =>
  ({ id, conversationId: `c-${id}`, agentId: "leo", title: `Task ${id}`, goal: `Goal ${id}`, status, createdBy: "user", background: false, createdAt: ago(days), updatedAt: ago(days), ...more }) as Task;
const render = () => renderToStaticMarkup(createElement(TasksPage));
const order = (html: string, words: string[]) => words.map((w) => html.indexOf(w));

describe("the Tasks page", () => {
  beforeEach(() => projects.set([]));

  it("lists the tasks in the groups used everywhere, what waits for the person first", () => {
    tasks.set([
      task("done", "done", 3),
      task("failed", "failed", 2),
      task("queued", "queued", 1),
      task("running", "running", 1),
      task("asks", "waiting_input", 4, { question: "Which colour?" }),
      task("card", "waiting_approval", 5),
      task("paused", "paused", 6, { resumeAt: new Date(Date.now() + 3_600_000).toISOString() }),
      task("broken", "interrupted", 7),
    ]);
    const html = render();
    const titles = (["needsYou", "working", "queued", "over"] as const).map((g) => t(`agentTasks.group.${g}`));
    const at = order(html, titles);
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    // Every status has its group: a pause and a break are the person's move, a failure is over.
    const [needsYou, working, queued, over] = at;
    const inGroup = (id: string) => html.indexOf(`Task ${id}<`);
    for (const id of ["asks", "card", "paused", "broken"]) expect(inGroup(id)).toBeGreaterThan(needsYou), expect(inGroup(id)).toBeLessThan(working);
    expect(inGroup("running")).toBeGreaterThan(working);
    expect(inGroup("running")).toBeLessThan(queued);
    expect(inGroup("queued")).toBeGreaterThan(queued);
    expect(inGroup("queued")).toBeLessThan(over);
    // The latest change first inside a group.
    expect(order(html, ["Task failed<", "Task done<"]).every((i) => i > over)).toBe(true);
    expect(inGroup("failed")).toBeLessThan(inGroup("done"));
    const waiting = order(html, ["Task asks<", "Task card<", "Task paused<", "Task broken<"]);
    expect([...waiting].sort((a, b) => a - b)).toEqual(waiting);
  });

  it("shows the latest few finished tasks, the rest behind one row", () => {
    tasks.set([1, 2, 3, 4, 5, 6, 7, 8].map((n) => task(`f${n}`, "done", n)));
    const html = render();
    expect(html).toContain(t("agentTasks.more", { n: 3 }));
    for (const n of [1, 2, 3, 4, 5]) expect(html).toContain(`Task f${n}<`);
    for (const n of [6, 7, 8]) expect(html).not.toContain(`Task f${n}<`);
    // What finished over a month ago is offered once the month is in sight.
    expect(html).not.toContain(t("tasks.earlier", { n: 1 }));
  });

  it("keeps what finished over a month ago behind Earlier, with the way to delete it", () => {
    tasks.set([task("new", "done", 2), task("old1", "done", 40), task("old2", "cancelled", 50)]);
    const html = render();
    expect(html).toContain("Task new<");
    expect(html).not.toContain("Task old1<");
    expect(html).toContain(t("tasks.earlier", { n: 2 }));
    expect(html).toContain(t("tasks.deleteEarlier", { n: 2 }));
  });

  it("keeps a project's name on its task and opens it in the project", () => {
    projects.set([{ id: "site", name: "Corner bakery" }] as never);
    tasks.set([task("p1", "running", 1, { projectId: "site" }), task("step", "running", 1, { projectId: "site", kind: "stage", parentTaskId: "p1" } as Partial<Task>)]);
    const html = render();
    expect(html).toContain("Corner bakery");
    expect(html).toContain('href="/projects/site/p1"');
    // A workflow's step is not a row of its own.
    expect(html).not.toContain("Task step<");
  });

  it("says there is nothing yet, with the ways to start", () => {
    tasks.set([]);
    const html = render();
    expect(html).toContain(t("tasks.empty"));
    expect(html).toContain(t("tasks.new"));
    expect(html).toContain(t("triggers.useForm"));
  });
});
