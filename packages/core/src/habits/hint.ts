// The text the hub adds before a request of the person that may be a repeat (habits/index.ts decides when). English
// and not translated: it is for the model. It shows the person's own words and the labels made from them, never an
// errand's goal: an agent that read a hostile page could word a goal oddly, and that must not shape an offer.
import type { Proposal } from "./rules.ts";
import type { Entry } from "./store.ts";

/** How many earlier requests and how many groups one hint lists, and how long it may be. */
export const HINT_MAX_ENTRIES = 6;
export const HINT_MAX_GROUPS = 3;
export const HINT_MAX_CHARS = 1500;
/** How much of a request's words a line shows: in the list, and inside a group's line. */
const LINE_TEXT_MAX = 80;
const GROUP_TEXT_MAX = 50;
/** How many of a group's requests its line shows (the newest). */
export const HINT_GROUP_ENTRIES = 2;

export interface HintInput {
  /** This request's id: the agent names it with the earlier ones. Not needed with a skill alone. */
  current?: string;
  /** Earlier requests that look like this one, oldest first. */
  entries: Entry[];
  /** Groups that are a repeat by themselves, whatever this request's words are. */
  groups: Array<{ label: string; entries: Entry[] }>;
  /**
   * A skill that may be for this job. Alone, nothing is offered. With requests or groups listed after it, the skill is
   * of a job that only looks like this one, and this one may still be offered.
   */
  skill?: string;
  /** The skill was made from requests like this one (else: an earlier alike request was done with it). */
  made?: boolean;
  /** With a skill alone: its requests come at one time of day, and the person was not asked about a schedule yet. */
  schedule?: Proposal;
  timezone: string;
}

const HEAD = "[Habits] Earlier requests of the person to you that may be the same job as this one";
const ALSO_HEAD = "If it is another job, these are earlier requests of the person to you that may be the same job as this one";
const GROUPS_HEAD = "Requests the hub grouped as one job, whatever this request's words are:";
const OFFER =
  "If this request is the same job as some of them (the same thing wanted, the same givens), then in the turn that gives the person the result " +
  "(also when an errand brings it back) add one line in their language offering to keep it as a skill, and call hub_skill_save with habit " +
  "{entries: [the ids you mean, this request's too]}. The hub counts them and refuses when it is not a repeat yet. If it is not the same job, say nothing about this. " +
  "If the person says no in words, call hub_habit_dismiss.";

/**
 * What the agent is told when a habit's requests come at one time of day: to ask the person once, with buttons. The
 * hub makes no trigger; the agent does, after their yes.
 */
export function scheduleLine(p: Proposal, skill: string): string {
  return (
    `The person asked for this around ${p.time} on ${p.days === "weekdays" ? "weekdays" : "every day"}: ask them once whether to send it by itself at that time, and call show_choices for the yes and no buttons under your question (without that call there are no buttons). ` +
    `On yes: trigger_create {name, kind: "schedule", cron: "${p.cron}", skill: "${skill}", prompt: to do the skill and give the result here}. On no, leave it.`
  );
}

function when(at: string, timeZone: string): string {
  const parts = (zone: string) =>
    Object.fromEntries(
      new Intl.DateTimeFormat("en-GB", { timeZone: zone, hourCycle: "h23", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })
        .formatToParts(new Date(at))
        .map((p) => [p.type, p.value]),
    );
  let p: Record<string, string>;
  try {
    p = parts(timeZone);
  } catch {
    p = parts("UTC");
  }
  return `${p.weekday}, ${p.day} ${p.month}, ${p.hour}:${p.minute}`;
}

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

function line(e: Entry, timezone: string, max: number): string {
  return `${e.id} · ${when(e.at, timezone)} · «${clip(e.text, max)}»`;
}

export function hintText(i: HintInput): string {
  let skill: string | undefined;
  if (i.skill) {
    const how = `If this is that job, do it with the skill through the hub: skill_load ${i.skill}, or skill_run ${i.skill} when it has a script.`;
    skill = i.made
      ? `[Habits] You have the skill "${i.skill}", made from requests like this one. ${how}`
      : `[Habits] An earlier request like this one was done with your skill "${i.skill}". ${how}`;
    if (!i.entries.length && !i.groups.length) return i.schedule ? `${skill}\n${scheduleLine(i.schedule, i.skill)}` : skill;
  }
  const entries = i.entries.slice(-HINT_MAX_ENTRIES).map((e) => `- ${line(e, i.timezone, LINE_TEXT_MAX)}`);
  const groups = i.groups.slice(0, HINT_MAX_GROUPS).map(
    (g) =>
      `- "${g.label}": ${g.entries
        .slice(-HINT_GROUP_ENTRIES)
        .map((e) => line(e, i.timezone, GROUP_TEXT_MAX))
        .join("; ")}`,
  );
  const head = `${skill ? ALSO_HEAD : HEAD}${i.current ? ` (this one is ${i.current})` : ""}:`;
  const build = () => [...(skill ? [skill] : []), head, ...entries, ...(groups.length ? [GROUPS_HEAD, ...groups] : []), OFFER].join("\n");
  // Over the cap: whole lines go, the groups' first (from the last one), then the oldest requests. The instruction stays.
  while (build().length > HINT_MAX_CHARS && (groups.length || entries.length)) {
    if (groups.length) groups.pop();
    else entries.shift();
  }
  return build();
}
