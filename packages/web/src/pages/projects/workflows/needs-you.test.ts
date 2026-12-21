import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Project, Task } from "@piomio/shared";
import type { WorkflowRun } from "@piomio/shared/workflows";
import { t } from "../../../i18n";
import { NeedsYou } from "./Decisions";

vi.mock("../../../state/app", async () => {
  const { createStore } = await import("../../../lib/store");
  return { tasks: createStore([]) };
});
vi.mock("../../../state/workflows", () => ({ answerBudget: async () => {}, answerDecision: async () => {}, flowAction: async () => {} }));
vi.mock("../../../state/toast", () => ({ toast() {} }));
vi.mock("wouter", () => ({ Link: ({ children }: any) => createElement("a", {}, children) }));

const project = { id: "site", name: "Site", meta: {} } as Project;
const run = (over: Partial<WorkflowRun>): WorkflowRun => ({ workflowId: "w", name: "Quick", stages: [], at: 0, round: 0, maxRounds: 3, jobs: {}, ...over });
const render = (flow: Partial<WorkflowRun> | undefined, more: { status?: string; only?: readonly ("decisions" | "criteria")[]; project?: Project } = {}) =>
  renderToStaticMarkup(createElement(NeedsYou, { project: more.project ?? project, task: { id: "t1", status: more.status ?? "running", ...(flow ? { flow: run(flow) } : {}) } as Task, only: more.only }));
/** What each button of the block says, in order. */
const buttons = (html: string) => [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((m) => m[1].replace(/<[^>]+>/g, ""));

const decision = { id: "d1", question: "Blue or green?", options: ["Blue", "Green"], assume: "Blue", stage: "code", askedAt: "2026-12-20T10:00:00.000Z" };
const criteria = [
  { id: "c1", text: "the tests pass", proof: { kind: "checked" as const, how: "npm test", at: "2026-12-20T10:05:00.000Z" } },
  { id: "c2", text: "the footer shows the year" },
];
const overlap = [{ taskId: "t2", files: ["src/cart.ts"] }];

describe("the Needs you block of a project task", () => {
  it("is not there when the task has nothing for the person", () => {
    expect(render({})).toBe("");
    expect(render(undefined)).toBe("");
  });

  it("lists the four as rows of one block, each folded behind its own line", () => {
    const html = render({ decisions: [decision], criteria, budget: { usd: 4 }, overlap });
    expect(html.match(/<section/g)).toHaveLength(1);
    expect(html).toContain(t("flow.needs.title"));
    // A row's button says its line and nothing else: the list opens on a click.
    expect(buttons(html)).toEqual([t("flow.decisions.open", { n: 1 }), t("flow.criteria.line", { n: 2, checked: 1 }), t("flow.overlap.line", { n: 1, files: 1 })]);
    expect(html).toContain(t("flow.budget.line", { spent: "$0", cap: "$4" }));
    expect(html).toContain('role="meter"');
    expect(html).not.toContain("Blue or green?");
    expect(html).not.toContain("the footer shows the year");
    expect(html).not.toContain("bg-warning-soft");
  });

  it("opens and marks what the task holds for, first", () => {
    const html = render({ decisions: [decision], criteria, held: true, overlap }, { status: "waiting_input" });
    expect(html.indexOf(t("flow.decisions.held", { n: 1 }))).toBeLessThan(html.indexOf(t("flow.criteria.held", { n: 1 })));
    expect(html.indexOf(t("flow.criteria.held", { n: 1 }))).toBeLessThan(html.indexOf(t("flow.overlap.line", { n: 1, files: 1 })));
    expect(html.match(/bg-warning-soft/g)).toHaveLength(2);
    // Open in place: the question with its options, and each line of "done" with its proof.
    for (const word of ["Blue or green?", "Green", t("flow.decisions.assumed"), "the footer shows the year", t("flow.criteria.none")]) expect(html).toContain(word);
    // "Deliver anyway" waits until the choices are answered.
    expect(html).not.toContain(t("flow.criteria.deliver"));
    expect(render({ criteria, held: true })).toContain(t("flow.criteria.deliver"));
  });

  it("asks at the budget's cap, with both answers on the row, ahead of what only tells", () => {
    const html = render({ criteria, budget: { usd: 4, paused: true, cap: 4, spent: 4.02, step: 4 } }, { status: "waiting_input" });
    expect(html.indexOf(t("flow.budget.paused", { spent: "$4.02", cap: "$4" }))).toBeLessThan(html.indexOf(t("flow.criteria.line", { n: 2, checked: 1 })));
    expect(buttons(html)).toEqual([t("flow.budget.extend", { more: "$4" }), t("flow.budget.stop"), t("flow.criteria.line", { n: 2, checked: 1 })]);
    expect(html).not.toContain('role="meter"');
  });

  it("shows the project's budget for a task with none of its own", () => {
    expect(render({}, { project: { ...project, meta: { budget: { taskUsd: 5 } } } as Project })).toContain(t("flow.budget.line", { spent: "$0", cap: "$5" }));
  });

  it("lists only the choices and what done means above a review's page", () => {
    const html = render({ decisions: [decision], criteria, budget: { usd: 4 }, overlap }, { only: ["decisions", "criteria"] });
    expect(buttons(html)).toEqual([t("flow.decisions.open", { n: 1 }), t("flow.criteria.line", { n: 2, checked: 1 })]);
    expect(html).not.toContain(t("flow.budget.line", { spent: "$0", cap: "$4" }));
    expect(render({ budget: { usd: 4 }, overlap }, { only: ["decisions", "criteria"] })).toBe("");
  });
});
