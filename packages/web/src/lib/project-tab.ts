// A project's page has two tabs: its tasks (what the page opens on) and its set-up (workflows, runs, the project's
// facts and who may work on it). The tab is in the address, so a link can point at the set-up: `?tab=setup`; the
// tasks tab has no parameter.

export type ProjectTab = "tasks" | "setup";
export const PROJECT_TABS: readonly ProjectTab[] = ["tasks", "setup"];

/** The tab an address's query asks for (wouter's `useSearch()`, with or without the leading "?"). */
export function projectTab(search: string | null | undefined): ProjectTab {
  return new URLSearchParams(search ?? "").get("tab") === "setup" ? "setup" : "tasks";
}

/** A project's page on a tab. */
export function projectPath(id: string, tab: ProjectTab = "tasks"): string {
  return `/projects/${encodeURIComponent(id)}${tab === "setup" ? "?tab=setup" : ""}`;
}
