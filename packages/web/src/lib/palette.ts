// The search palette's own rules: how typed words rank its rows, and when a line is a message for an agent.

export function filterItems<T extends { title: string; group: string; words?: string; found?: string }>(items: T[], q: string, most = FOUND_MOST): T[] {
  const query = q.trim().toLowerCase();
  if (!query) return items;
  const words = query.split(/\s+/);
  // The words behind a row are searched once the typing says something: two letters are in every sentence.
  const deep = words.every((w) => w.length >= 3);
  const seen = new Map<string, number>();
  return items
    .map((it) => {
      const hay = `${it.title} ${it.group} ${deep ? (it.words ?? "") : ""}`.toLowerCase();
      if (!words.every((w) => hay.includes(w))) return null;
      const title = it.title.toLowerCase();
      // The name starts so, the name has the words, only the words behind the row have them.
      return { it, score: title.startsWith(query) ? 0 : words.every((w) => title.includes(w)) ? 1 : 2 };
    })
    .filter((x): x is { it: T; score: number } => !!x)
    .sort((a, b) => a.score - b.score)
    .map((x) => x.it)
    .filter((it) => {
      // Long lists (tasks) show their best few: the rest is one more word away.
      if (!it.found) return true;
      const n = (seen.get(it.found) ?? 0) + 1;
      seen.set(it.found, n);
      return n <= most;
    });
}

/** How many rows of one long list (`found`: tasks, channels, projects) the palette shows for the typed words. */
export const FOUND_MOST = 6;

/**
 * Tasks as the palette finds them: what is going on or waits first, then the newest. Errands are the agents' own
 * thinking, not tasks.
 */
export function tasksToFind<T extends { kind?: string; status: string; updatedAt: string }>(list: readonly T[], active: readonly string[]): T[] {
  return list
    .filter((task) => task.kind !== "errand")
    .slice()
    .sort((a, b) => Number(active.includes(b.status)) - Number(active.includes(a.status)) || (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
}

/**
 * "Researcher find last week's papers": a line that starts with an agent's name (whole, or the start of it when only
 * one agent's name starts so) and goes on with words is a message for that agent. A line that is itself the start of
 * an agent's name stays a search.
 */
export function agentMessage<A extends { id: string; name: string }>(q: string, list: A[]): { agent: A; text: string } | undefined {
  const line = q.trimStart();
  const lower = line.toLowerCase();
  // A line that is an agent's name, whole or still being typed ("Research le" with a "Research lead" in the team), is
  // a search for that agent, not words for another one whose name is shorter.
  const typed = lower.trim();
  if (list.some((a) => a.name.trim().toLowerCase().startsWith(typed))) return undefined;
  // The whole name first, the longest one winning ("Research lead" before "Research").
  for (const a of list.slice().sort((x, y) => y.name.length - x.name.length)) {
    const name = a.name.trim().toLowerCase();
    if (!name || !lower.startsWith(name)) continue;
    const rest = line.slice(name.length);
    if (/^[\s:,]/.test(rest) && rest.replace(/^[\s:,]+/, "").trim()) return { agent: a, text: rest.replace(/^[\s:,]+/, "").trim() };
  }
  const m = /^(\S{2,})[\s:,]+(\S[\s\S]*)$/.exec(line);
  if (!m) return undefined;
  const start = m[1].toLowerCase();
  const named = list.filter((a) => a.name.trim().toLowerCase().startsWith(start));
  return named.length === 1 ? { agent: named[0], text: m[2].trim() } : undefined;
}
