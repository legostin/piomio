// A sandbox's denied folders split around the folders a session works in. Codex keeps a permission profile's deny
// entries in a command it runs outside its sandbox (an escalated one) but drops every narrower allow: a workspace
// inside a denied folder (a project's worktree in the hub's data folder) is then closed to it, and Node dies at start
// with "EPERM: operation not permitted, uv_cwd". So a denied folder that holds a kept one is denied entry by entry
// instead, all the way down to the kept folder, as it is when the session starts.

import { readdirSync } from "node:fs";
import { join, sep } from "node:path";

const inside = (path: string, dir: string): boolean => path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep);

/**
 * `deny` with each folder that holds one of `keep` replaced by its entries, except the ones on the way to a kept
 * folder (split the same way) and the kept folders themselves. A deny that is a kept folder or inside one goes; a
 * folder that cannot be listed (not there) stays denied whole.
 */
export function denyAround(deny: string[], keep: string[], list: (dir: string) => string[] = (dir) => readdirSync(dir)): string[] {
  const out: string[] = [];
  const split = (dir: string): void => {
    if (keep.some((k) => inside(dir, k))) return;
    const within = keep.filter((k) => inside(k, dir));
    if (!within.length) return void out.push(dir);
    let names: string[];
    try {
      names = list(dir);
    } catch {
      return void out.push(dir);
    }
    for (const name of names) split(join(dir, name));
  };
  for (const d of deny) split(d);
  return out;
}
