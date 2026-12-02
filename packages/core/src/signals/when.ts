// When a trigger runs, in words for people (the triggers page, the phone), in the reader's language. The model reads
// the plain cron instead (schedule.ts describeSchedule).

import type { ErrorParams } from "./errors.ts";
import type { Subscription, Trigger } from "./types.ts";

type Translate = (key: string, params?: ErrorParams) => string;

const pad = (n: string | number) => String(n).padStart(2, "0");

/** A short weekday name in `locale` (0 = Sunday); 2026-10-25 is a Sunday. */
const weekday = (d: number, locale: string) => new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" }).format(Date.UTC(2026, 9, 25 + d, 12));

/** Weekdays in words: every day, weekdays, weekends, or their names Monday first. */
function days(list: number[], tr: Translate, locale: string): string {
  const set = [...new Set(list)].sort();
  if (set.length === 7) return tr("when.everyDay");
  if (set.length === 5 && [1, 2, 3, 4, 5].every((d) => set.includes(d))) return tr("when.weekdays");
  if (set.length === 2 && set.includes(0) && set.includes(6)) return tr("when.weekends");
  return [...set.filter((d) => d !== 0), ...set.filter((d) => d === 0)].map((d) => weekday(d, locale)).join(", ");
}

/** A cron weekday field ("*", "1-5", "1,3,5", "0-6", 7 = Sunday) as weekdays, or undefined for anything else. */
function cronDays(field: string): number[] | undefined {
  if (field === "*") return [0, 1, 2, 3, 4, 5, 6];
  const out: number[] = [];
  for (const part of field.split(",")) {
    const m = /^(\d)(?:-(\d))?$/.exec(part);
    if (!m) return undefined;
    const [from, to] = [Number(m[1]), Number(m[2] ?? m[1])];
    if (from > to || to > 7) return undefined;
    for (let d = from; d <= to; d++) out.push(d % 7);
  }
  return out;
}

/** A cron in words for the usual shapes (every N minutes, hourly, at times on some days); the expression otherwise. */
export function cronText(cron: string, tr: Translate, locale: string): string {
  const [min, hour, dom, mon, dow] = cron.trim().split(/\s+/);
  if (dom === "*" && mon === "*") {
    const step = /^\*\/(\d+)$/.exec(min);
    if (step && hour === "*" && dow === "*") return tr("when.everyMinutes", { n: Number(step[1]) });
    if (/^\d{1,2}$/.test(min) && hour === "*" && dow === "*") return Number(min) === 0 ? tr("when.hourly") : tr("when.hourlyAt", { minute: pad(min) });
    const weekdays = cronDays(dow);
    if (/^\d{1,2}$/.test(min) && /^\d{1,2}(,\d{1,2})*$/.test(hour) && weekdays) {
      const times = hour
        .split(",")
        .map((h) => `${pad(h)}:${pad(min)}`)
        .join(", ");
      return tr("when.daysAt", { days: days(weekdays, tr, locale), times });
    }
  }
  return tr("when.cron", { cron });
}

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
const upperFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** A source's title from the catalog ("When a task fails"); undefined when it has none (a translator answers a missing key with the key). */
function sourceTitle(type: string, tr: Translate): string | undefined {
  const key = `source.${type}`;
  const title = tr(key);
  return title === key || title.endsWith(`.${key}`) ? undefined : title;
}

/** Minutes of idle time in the largest whole unit: 1440 is a day, 90 stays minutes. */
function idleText(minutes: number, tr: Translate): string {
  if (minutes % 1440 === 0) return tr("when.idleDays", { n: minutes / 1440 });
  if (minutes % 60 === 0) return tr("when.idleHours", { n: minutes / 60 });
  return tr("when.idleMinutes", { n: minutes });
}

/** One subscription as a condition, lower case: its source's title, or its type, and its idle time when it asks for one. */
function subText(s: Subscription, tr: Translate): string {
  const what = lowerFirst(sourceTitle(s.type, tr) ?? tr("when.signals", { types: s.type }));
  return s.idleMinutes ? tr("when.idle", { what, time: idleText(s.idleMinutes, tr) }) : what;
}

/** When `t` runs, for a person reading in `locale`: its kind's own condition, then each other subscription, joined with "or". */
export function whenText(t: Trigger, tr: Translate, locale: string, tz: string): string {
  const subs = t.on ?? [];
  if (t.kind === "signal") {
    // Types only, none asking for idle time: one line as before.
    if (!subs.some((s) => s.idleMinutes || sourceTitle(s.type, tr))) return kindText(t, tr, locale, tz);
    return upperFirst(subs.map((s) => subText(s, tr)).reduce((a, b) => tr("when.or", { a, b })));
  }
  return subs.reduce((a, s) => tr("when.or", { a, b: subText(s, tr) }), kindText(t, tr, locale, tz));
}

/** The condition a trigger's kind stands for. */
function kindText(t: Trigger, tr: Translate, locale: string, tz: string): string {
  switch (t.kind) {
    case "schedule":
      return cronText(t.cron ?? "", tr, locale);
    case "once":
      return tr("when.once", { at: t.at ? new Intl.DateTimeFormat(locale, { timeZone: tz, dateStyle: "medium", timeStyle: "short" }).format(new Date(t.at)) : "" });
    case "watch":
      return tr("when.watch", { n: t.intervalMinutes ?? 60, target: `${t.url}${t.selector ? ` [${t.selector}]` : ""}${t.jsonPath ? ` {${t.jsonPath}}` : ""}` });
    case "event":
      return tr("when.webhook");
    case "signal":
      return tr("when.signals", { types: (t.on ?? []).map((s) => s.type).join(", ") });
    case "heartbeat":
      return tr("when.daysAt", { days: days(t.weekdays ?? [], tr, locale), times: (t.times ?? []).join(", ") });
  }
}
