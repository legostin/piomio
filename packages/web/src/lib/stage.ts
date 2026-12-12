// The stage is what the window shows beside the sidebar: a chat, a task, a project, a channel. The settings panel
// opens over it, and a panel section's own address ("/tasks", "/skills") is only a way to open that section: the stage
// stays where the person was. This remembers where that is.

let last: string | undefined;

/** The page the stage shows now (not a panel section's address). */
export function rememberStage(path: string): void {
  last = path;
}

/** Where the stage goes when a panel section's address is opened: back where it was, the start page on a cold start. */
export function stagePath(search = ""): string {
  const path = last ?? "/";
  return search ? `${path}?${search}` : path;
}

/** For tests. */
export function forgetStage(): void {
  last = undefined;
}
