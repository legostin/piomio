// Where a project task works: its branch name, its worktree's folder on the project's computer, the folder its
// setup's package caches share, and the approval mark of a setup list.

import { createHash } from "node:crypto";
import { dirname, join } from "node:path";

const CYRILLIC: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z", и: "i", й: "y", к: "k", л: "l", м: "m", н: "n",
  о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "h", ц: "ts", ч: "ch", ш: "sh", щ: "sch", ъ: "", ы: "y", ь: "",
  э: "e", ю: "yu", я: "ya",
};

/** `piomio/<slug of the title>-<last 4 of the task id>`: readable, and unique per task. */
export function branchFor(task: { id: string; title: string }): string {
  const words = [...task.title.toLowerCase()]
    .map((c) => CYRILLIC[c] ?? c)
    .join("")
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)
    .replace(/-+$/, "");
  const id = task.id.replace(/[^a-zA-Z0-9]/g, "").slice(-4) || "0000";
  return `piomio/${words || "task"}-${id}`;
}

/**
 * The task's worktree: `<dataDir>/worktrees/<project>/<task>` on the hub's own computer,
 * `<workspacesRoot>/projects/<project>/<task>` on a node (outside what the node mirrors to the hub).
 */
export function worktreePath(o: { local: boolean; dataDir: string; workspacesRoot?: string; projectId: string; taskId: string }): string {
  return o.local ? join(o.dataDir, "worktrees", o.projectId, o.taskId) : join(o.workspacesRoot ?? "", "projects", o.projectId, o.taskId);
}

/** The hub's own clone of a project on a computer other than the project's, beside the task worktrees made from it there. */
export function mirrorPath(worktree: string): string {
  return join(dirname(worktree), ".mirror");
}

/** The package caches a project's setups share (one download of the dependencies for all its tasks). */
export function cacheDir(worktree: string): string {
  return join(dirname(worktree), ".cache");
}

/** Environment that points the common package managers' caches at `cache` (inside what the sandbox lets them write). */
export function cacheEnv(cache: string): Record<string, string> {
  return {
    XDG_CACHE_HOME: cache,
    npm_config_cache: join(cache, "npm"),
    YARN_CACHE_FOLDER: join(cache, "yarn"),
    npm_config_store_dir: join(cache, "pnpm"),
    PIP_CACHE_DIR: join(cache, "pip"),
    GOCACHE: join(cache, "go-build"),
    GOMODCACHE: join(cache, "go-mod"),
  };
}

/** What the person approved: this exact list of commands, in this order. */
export function setupHash(setup: string[]): string {
  return createHash("sha256").update(JSON.stringify(setup)).digest("hex");
}
