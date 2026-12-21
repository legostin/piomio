import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, Task } from "@piomio/shared";
import { t } from "../../i18n";
import { projectView } from "../../state/projects";
import { ProjectPage } from "./ProjectPage";

const where = vi.hoisted(() => ({ search: "" }));

vi.mock("../../lib/native", () => ({ native: null }));
vi.mock("../../state/app", async () => {
  const { createStore } = await import("../../lib/store");
  return {
    agents: createStore([{ id: "leo", name: "Leo" }, { id: "mia", name: "Mia" }]),
    session: createStore(null),
    machineActivity: createStore([]),
    reconnected: { on: () => () => {} },
    hubEvents: { on: () => () => {} },
    ensureAgents() {},
    ensureMachineActivity() {},
  };
});
vi.mock("../../state/projects", async (original) => {
  const { createStore } = await import("../../lib/store");
  const real = await original<typeof import("../../state/projects")>();
  return { ...real, projects: createStore([]), projectView: createStore(null), ensureProjects() {}, loadProject: async () => {} };
});
vi.mock("../../state/workflows", () => ({ patchProject: async () => {}, projectInfo: async () => ({}), projectStats: async () => ({}), rescanProject: async () => ({ repos: [] }), setProjectRepos: async () => {}, startProjectTask: async () => ({}) }));
vi.mock("../../state/toast", () => ({ toast() {} }));
vi.mock("../../components/Layout", () => ({ TopBar: ({ children }: any) => createElement("header", {}, children) }));
vi.mock("../chat/AgentMenu", () => ({ MoreButton: () => null }));
vi.mock("./ProjectMenu", () => ({ useProjectMenu: () => ({ openFor: undefined, toggle() {}, element: null }), ProjectArchivedBar: () => null }));
vi.mock("./type-in-chat", () => ({ typeInChat: async () => {} }));
vi.mock("./workflows/TemplateGallery", () => ({ TemplateGallery: () => null }));
vi.mock("./workflows/WorkflowBuilder", () => ({ WorkflowBuilder: () => null }));
vi.mock("wouter", () => ({ Link: ({ children, href }: any) => createElement("a", { href }, children), useLocation: () => ["/projects/site", () => {}], useSearch: () => where.search }));

const project = { id: "site", name: "Corner bakery", machine: "local", path: "/code/site", baseBranch: "main", description: "The shop's site", instructions: "Run the tests", agents: ["leo"], createdAt: "", updatedAt: "" } as unknown as Project;
const task = { id: "t1", conversationId: "c1", agentId: "leo", title: "Fix the footer", goal: "", status: "running", createdBy: "user", background: false, updatedAt: "2026-12-20T10:00:00.000Z" } as Task;
const render = (search = "") => {
  where.search = search;
  return renderToStaticMarkup(createElement(ProjectPage, { id: "site" }));
};
/** The tab panels of the page, and whether each is hidden. */
const panels = (html: string) => [...html.matchAll(/<div role="tabpanel" class="([^"]*)"/g)].map((m) => (/(^| )hidden( |$)/.test(m[1]) ? "hidden" : "shown"));

describe("a project's page", () => {
  beforeEach(() => projectView.set({ project, tasks: [task] }));

  it("has two tabs and opens on the tasks", () => {
    const html = render();
    expect(html).toContain(`aria-selected="true" class="press rounded-lg px-2.5 py-1 text-[13px] font-medium bg-row-active text-fg">${t("projects.tab.tasks")}<`);
    expect(html).toContain(`>${t("projects.tab.setup")}<`);
    expect(panels(html)).toEqual(["shown"]);
    for (const word of [t("projects.composer.placeholder"), "Fix the footer", t("projects.group.working")]) expect(html).toContain(word);
    // The set-up is not on this tab, and nothing opens a side panel any more.
    for (const word of [t("workflow.section"), t("projects.runs.title"), t("projects.info.description"), t("projects.info.agents")]) expect(html).not.toContain(word);
    expect(html).not.toContain("<aside");
  });

  it("opens the set-up from its address: workflows, runs and everything the Info panel held", () => {
    const html = render("tab=setup");
    expect(html).toContain(`aria-selected="true" class="press rounded-lg px-2.5 py-1 text-[13px] font-medium bg-row-active text-fg">${t("projects.tab.setup")}<`);
    // The tasks stay behind it (a request half typed in the composer is kept), out of sight.
    expect(panels(html)).toEqual(["hidden", "shown"]);
    const setup = html.slice(html.lastIndexOf('<div role="tabpanel"'));
    for (const word of [
      t("workflow.section"),
      t("workflow.new"),
      t("projects.runs.title"),
      t("projects.info.description"),
      "The shop&#x27;s site",
      t("projects.info.principles"),
      "Run the tests",
      t("projects.info.version"),
      t("projects.info.repo"),
      t("projects.info.stack"),
      t("projects.info.computer"),
      "/code/site",
      t("projects.info.base"),
      t("projects.info.workflows"),
      t("projects.info.tasks"),
      t("projects.repos.several"),
      t("projects.info.links"),
      t("projects.info.notes"),
      t("projects.info.agents"),
      "Mia",
      t("projects.info.inChat"),
    ])
      expect(setup).toContain(word);
    expect(setup).not.toContain(t("projects.composer.placeholder"));
  });

  it("lists a project of many repositories with their order on the set-up", () => {
    projectView.set({ project: { ...project, repos: [{ path: "api", baseBranch: "main" }, { path: "web", baseBranch: "main" }] } as Project, tasks: [] });
    const html = render("tab=setup");
    expect(html).toContain(t("projects.repos.title"));
    expect(html).toContain("api");
  });
});
