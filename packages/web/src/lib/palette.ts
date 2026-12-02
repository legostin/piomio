// The search palette's own rules: how typed words rank its rows, and when a line is a message for an agent.

export function filterItems<T extends { title: string; group: string }>(items: T[], q: string): T[] {
  const query = q.trim().toLowerCase();
  if (!query) return items;
  const words = query.split(/\s+/);
  return items
    .map((it) => {
      const hay = `${it.title} ${it.group}`.toLowerCase();
      if (!words.every((w) => hay.includes(w))) return null;
      return { it, score: it.title.toLowerCase().startsWith(query) ? 0 : 1 };
    })
    .filter((x): x is { it: T; score: number } => !!x)
    .sort((a, b) => a.score - b.score)
    .map((x) => x.it);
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
