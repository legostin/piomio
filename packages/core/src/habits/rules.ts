// The rules of a habit (docs/superpowers/specs/2026-12-05-habit-skills-design.md), with no database and no model: the
// person's local time, which earlier requests look like this one, when requests count as a repeat, and when they come
// at one time of day. The look is generous on purpose: the agent judges whether it is the same job, the hub counts.
import { containment, overlap, stems } from "@piomio/shared";
import type { Entry } from "./store.ts";

/** The journal keeps the person's words this long. */
export const KEEP_DAYS = 90;
/** A habit that was offered is not offered again sooner than this. */
export const OFFER_GAP_DAYS = 7;
/** A skill not used for this long is marked unused. */
export const UNUSED_DAYS = 30;
/** The quick model groups requests at most once in this long. */
export const PASS_GAP_HOURS = 20;
/** How much of a request the journal keeps. */
export const ENTRY_TEXT_MAX = 300;
/** Asking again this soon in the same conversation is the same request (the first answer did not fit). */
export const SAME_ASK_MINUTES = 30;
/** The share of stems two requests must have in common to be shown to the agent as maybe one job. */
export const ALIKE_MIN = 0.5;
/** The overlap with a refused habit's words at which a request is that habit again. */
export const REFUSED_MIN = 0.5;

/** The grouping pass waits this long after nobody could answer it (no quick model signed in, the provider down). */
export const PASS_RETRY_MINUTES = 60;

/** Words that answer, agree or thank and ask for nothing: a message of these alone is not a request. */
const FILLER = new Set(
  [
    "да", "нет", "не", "ни", "ок", "окей", "ладно", "хорошо", "понял", "поняла", "понятно", "ясно", "ага", "угу", "спасибо", "благодарю", "отлично", "супер", "класс",
    "надо", "нужно", "давай", "пожалуйста", "точно", "конечно",
    "yes", "no", "not", "ok", "okay", "yep", "nope", "thanks", "thank", "you", "sure", "please", "good", "great", "fine", "nice", "cool", "got", "right",
  ].flatMap((w) => stems(w)),
);

/** The text asks for something: it has a content word that is not a bare yes, no, okay or thank-you. */
export function isRequest(text: string): boolean {
  return stems(text).some((s) => !FILLER.has(s));
}

const WEEKDAYS: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };
const SCHEDULE_WINDOW = 60;
const SCHEDULE_MIN = 3;
const SCHEDULE_STEP = 5;

function partsIn(at: Date, timeZone: string): Record<string, string> {
  const f = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
  });
  return Object.fromEntries(f.formatToParts(at).map((p) => [p.type, p.value]));
}

/** day "2026-12-05", minute of the day 0..1439, weekday 1 (Monday) .. 7, all in `timezone` (UTC when it is not one). */
export function localParts(at: Date, timezone: string): { day: string; minute: number; weekday: number } {
  let p: Record<string, string>;
  try {
    p = partsIn(at, timezone);
  } catch {
    p = partsIn(at, "UTC");
  }
  return { day: `${p.year}-${p.month}-${p.day}`, minute: Number(p.hour) * 60 + Number(p.minute), weekday: WEEKDAYS[p.weekday] ?? 1 };
}

/**
 * Loose likeness for the hint: the request's stems and the entry's share at least ALIKE_MIN of the smaller set. The
 * entry is read twice, by the person's words alone and with its errand goals (the agent wrote those in steadier
 * words than the person's), and the better of the two counts.
 */
export function alike(text: string, e: Pick<Entry, "text" | "goals">): boolean {
  const mine = stems(text);
  if (!mine.length) return false;
  const theirs = stems(e.text);
  if (containment(mine, theirs) >= ALIKE_MIN) return true;
  if (!e.goals.length) return false;
  return containment(mine, stems([e.text, ...e.goals].join(" "), 256)) >= ALIKE_MIN;
}

/** Strict likeness to a refused habit's sample: Jaccard overlap with any of its texts ≥ REFUSED_MIN. */
export function sameAsSample(text: string, sample: string[]): boolean {
  const mine = stems(text);
  return sample.some((s) => overlap(mine, stems(s)) >= REFUSED_MIN);
}

/** Entries of one conversation less than SAME_ASK_MINUTES after the last one kept count once (the earliest stays). Oldest first. */
export function distinctAsks<T extends Pick<Entry, "conversationId" | "at">>(entries: T[]): T[] {
  const sorted = [...entries].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const lastKept = new Map<string, number>();
  const out: T[] = [];
  for (const e of sorted) {
    const t = Date.parse(e.at);
    const last = lastKept.get(e.conversationId);
    if (last !== undefined && t - last < SAME_ASK_MINUTES * 60_000) continue;
    lastKept.set(e.conversationId, t);
    out.push(e);
  }
  return out;
}

/** Three requests in all, or two on different local days, after distinctAsks. */
export function isRepeat(entries: Pick<Entry, "conversationId" | "at" | "day">[]): boolean {
  const asks = distinctAsks(entries);
  return asks.length >= 3 || new Set(asks.map((e) => e.day)).size >= 2;
}

/** A schedule to offer: the time of day ("18:30"), which days, and the cron for a trigger. */
export interface Proposal {
  time: string;
  days: "weekdays" | "daily";
  cron: string;
}

/**
 * At least three entries inside one 60-minute window of the day, on at least three different days: the time is their
 * middle rounded to five minutes, "weekdays" when every one of them was Monday to Friday. The window starts at some
 * entry's minute and does not wrap past midnight; of the windows that hold, the one with the most entries wins, the
 * earliest on a tie.
 */
export function scheduleProposal(entries: Pick<Entry, "day" | "minute" | "weekday">[]): Proposal | undefined {
  let best: Pick<Entry, "day" | "minute" | "weekday">[] | undefined;
  for (const start of [...new Set(entries.map((e) => e.minute))].sort((a, b) => a - b)) {
    const inside = entries.filter((e) => e.minute >= start && e.minute < start + SCHEDULE_WINDOW);
    if (inside.length < SCHEDULE_MIN || new Set(inside.map((e) => e.day)).size < SCHEDULE_MIN) continue;
    if (!best || inside.length > best.length) best = inside;
  }
  if (!best) return undefined;
  const mean = best.reduce((sum, e) => sum + e.minute, 0) / best.length;
  const minute = Math.min(Math.round(mean / SCHEDULE_STEP) * SCHEDULE_STEP, 24 * 60 - SCHEDULE_STEP);
  const h = Math.floor(minute / 60);
  const m = minute % 60;
  const days = best.every((e) => e.weekday >= 1 && e.weekday <= 5) ? "weekdays" : "daily";
  return {
    time: `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`,
    days,
    cron: `${m} ${h} * * ${days === "weekdays" ? "1-5" : "*"}`,
  };
}
