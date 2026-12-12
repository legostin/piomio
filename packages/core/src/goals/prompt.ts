// What a goal session and a reflection are told (goals/engine.ts). A session starts from the goal's brief, not from the
// last session's context: what success looks like, where it stands, the next step and the newest lines of its log,
// so each one is small and the cost of a long goal does not grow with its age.

import type { AutonomyMode, Goal, GoalEvent } from "@piomio/shared";

const when = (iso: string, tz: string) => {
  try {
    return new Intl.DateTimeFormat("en-GB", { timeZone: tz, dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));
  } catch {
    return iso;
  }
};

const KIND_LINE = {
  explore:
    "This is an EXPLORE goal: you read, search, browse, compare, measure and think, and change nothing outside your own folder and the hub's notes (the hub refuses changes in this session). What you find is the work: keep it in the goal's state, in files in your folder, in memory, or in a page.",
  act: "This is an ACT goal the person agreed to: you may change things to reach it, within your usual rules (what needs the person's yes still asks them on a card, and you go on with other steps meanwhile).",
} as const;

/** The opening of a session on one goal. */
export function goalSessionPrompt(g: Goal, events: GoalEvent[], o: { timezone: string }): string {
  const lines = [
    `This is a session of your own work on one of your goals (${g.id}). Nobody asked for it now: you set aside this time for the goal.`,
    "",
    `Goal: ${g.title}`,
    `What success looks like: ${g.outcome}`,
    ...(g.why ? [`Why it matters: ${g.why}`] : []),
    `Kind: ${g.horizon === "ongoing" ? "ongoing (keep this true; it never finishes by itself)" : "finite (it ends when the outcome is reached)"}, priority ${g.priority === 1 ? "high" : g.priority === 3 ? "low" : "normal"}${g.origin === "person" ? ", set by the person" : ""}.`,
    "",
    KIND_LINE[g.kind],
    "",
    g.state ? `Where it stands (your last note): ${g.state}` : "This is the first session on it: find out where it stands, then plan.",
    ...(g.next ? [`The next step you planned: ${g.next}`] : []),
    ...(g.waiting ? [`You were waiting for: ${g.waiting}. Check whether it came.`] : []),
    ...(typeof g.progress === "number" && g.horizon === "finite" ? [`Your estimate of progress: ${g.progress}%.`] : []),
  ];
  const log = events.slice(0, 6).reverse();
  if (log.length) lines.push("", "The goal's latest log (oldest first):", ...log.map((e) => `- ${when(e.at, o.timezone)} ${e.kind}${e.by === "person" ? " (the person)" : e.by === "hub" ? " (the hub)" : ""}: ${e.text}`));
  lines.push(
    "",
    "How to work:",
    "- Make real progress in this session: a few solid steps, not a plan. Use everything you have (tools, the browser, the computers, projects and tasks, teammates via task_delegate) where it fits the goal.",
    "- Work that takes long or needs another agent: start it as a task (task_delegate) and wait for it in a later session (goal_progress waiting + next_in).",
    "- Spend carefully: this session is paid from your daily budget for your own work. Read what you need, not everything.",
    "- The person is not watching. If you truly cannot go on without them, say so in goal_progress (waiting + tell); for anything else keep going.",
    "- Before you end, call goal_progress once. The person reads state, next and waiting in their Now pane, so write them in the person's language (your default reply language), short and plain: state (where it stands now, a few sentences with the facts, links and numbers your next session needs), progress (finite goals), next (the next concrete step), next_in (when you want to look again: \"2h\", \"1d\"; soon if there is more to do now, later if you wait for something), waiting (what you wait for, if anything), done: true when the outcome is reached and checked, and tell only when the person should hear something now (a result, a finding worth their time, a question): one to three sentences in their language, as you would write to them.",
    "- Do not call notify for routine progress; tell is how you speak to the person from here.",
  );
  return lines.join("\n");
}

/** The opening of a reflection: a look over the agent's goals for what to take up, change or close. */
export function reflectionPrompt(goals: Goal[], o: { mode: AutonomyMode; timezone: string }): string {
  const open = goals.filter((g) => g.status === "active" || g.status === "paused" || g.status === "proposed");
  const closed = goals.filter((g) => g.status === "done" || g.status === "dropped").slice(0, 8);
  const line = (g: Goal) => `- ${g.id} [${g.status}, ${g.kind}, ${g.horizon}] “${g.title}”: ${g.outcome}${g.state ? ` — now: ${g.state}` : ""}`;
  const lines = [
    "This is a session of your own: look over your goals and decide what you should work on. Nobody asked for it now.",
    "",
    o.mode === "full"
      ? "You work with full autonomy: you choose your goals yourself, within your daily budget. A goal you add starts at once."
      : "You may take up EXPLORE goals yourself (reading and research that changes nothing): they start at once. A goal that would change things (ACT) is a proposal: the person starts it with a tap or says no.",
    "",
    open.length ? "Your open goals:" : "You have no open goals yet.",
    ...open.map(line),
    ...(closed.length ? ["", "Recently closed:", ...closed.map(line)] : []),
    "",
    "How to look:",
    "- Start from who you are (your role and instructions), what you know of the person (memory_search, self_recall: their recent words, plans, worries), what the team does, and what is going on now.",
    "- Good goals are specific to this person, worth their money and attention, and checkable: an outcome you can verify, not an activity. Prefer one strong goal to three weak ones; add none when nothing is worth it.",
    "- Add a goal with goal_propose (title in the person's language, outcome, why, kind, horizon, priority). Close or drop goals that are stale with goal_update and a reason; change priorities when the situation changed.",
    "- Do not start working on the goals here: their sessions come next. You may read to decide.",
    "- End with one line on what you decided. The person sees new goals in your chat on their own; do not call notify.",
  ];
  return lines.join("\n");
}
