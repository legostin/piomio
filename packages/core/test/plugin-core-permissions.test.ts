// A built-in plugin may call only the core methods its manifest lists (plugins/host.ts denies the rest, quietly for a
// caller that catches): every `core.call("…")` in a plugin's server code has to be in its permissions.core.
import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "..", "..");

function sources(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return n === "node_modules" || n === "test" ? [] : sources(p);
    return /\.(ts|tsx|js|mjs)$/.test(n) ? [p] : [];
  });
}

const plugins = ["plugins", "integrations"].flatMap((top) =>
  readdirSync(join(root, top))
    .map((id) => join(root, top, id))
    .filter((dir) => existsSync(join(dir, ".piomio-plugin", "plugin.json"))),
);

describe("built-in plugins' core permissions", () => {
  it.each(plugins.map((dir) => [dir.slice(root.length + 1), dir]))("%s declares every core method it calls", (_name, dir) => {
    const manifest = JSON.parse(readFileSync(join(dir, ".piomio-plugin", "plugin.json"), "utf8"));
    const granted: string[] = manifest.permissions?.core ?? [];
    const called = new Set(sources(dir).flatMap((f) => [...readFileSync(f, "utf8").matchAll(/core\.call(?:<[^(]*?>)?\(\s*"([\w.]+)"/g)].map((m) => m[1])));
    expect([...called].filter((m) => !granted.includes(m))).toEqual([]);
  });
});
