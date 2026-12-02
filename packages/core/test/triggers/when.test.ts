// When a trigger runs, in words, with core's catalogs.

import { describe, expect, it } from "vitest";
import { format, type Locale } from "@piomio/shared";
import { coreCatalog } from "../../src/i18n.ts";
import type { Trigger } from "../../src/signals/types.ts";
import { cronText, whenText } from "../../src/signals/when.ts";

const catalog = (l: Locale) => coreCatalog[l] as Record<string, string>;
const tr = (l: Locale) => {
  const c = catalog(l);
  return (key: string, params?: Record<string, string | number>) => format(c[`triggers.${key}`] ?? key, params, l);
};

describe("when a trigger runs, in words", () => {
  it("reads the usual crons", () => {
    const en = (cron: string) => cronText(cron, tr("en"), "en");
    expect(en("0 * * * *")).toBe("every hour");
    expect(en("15 * * * *")).toBe("every hour at :15");
    expect(en("*/30 * * * *")).toBe("every 30 minutes");
    expect(en("0 9 * * *")).toBe("every day at 09:00");
    expect(en("30 8 * * 1-5")).toBe("weekdays at 08:30");
    expect(en("0 9,18 * * 0,6")).toBe("weekends at 09:00, 18:00");
    expect(en("0 10 * * 1,3")).toBe("Mon, Wed at 10:00");
    expect(en("0 9 1 * *")).toBe("cron 0 9 1 * *");
  });

  it("in Russian too", () => {
    const ru = (cron: string) => cronText(cron, tr("ru"), "ru");
    expect(ru("0 * * * *")).toBe("каждый час");
    expect(ru("*/5 * * * *")).toBe("каждые 5 минут");
    expect(ru("0 8 * * *")).toBe("каждый день в 08:00");
    expect(ru("0 9 * * 1-5")).toBe("по будням в 09:00");
  });

  it("describes every kind", () => {
    const t = (over: Partial<Trigger>) => ({ id: "t", name: "n", prompt: "p", agentId: "a", enabled: true, maxRunsPerDay: 24, createdAt: "", updatedAt: "", createdBy: "user", state: {}, ...over }) as Trigger;
    const en = (x: Trigger) => whenText(x, tr("en"), "en", "Asia/Almaty");
    expect(en(t({ kind: "heartbeat", times: ["10:00", "18:00"], weekdays: [1, 2, 3, 4, 5] }))).toBe("weekdays at 10:00, 18:00");
    expect(en(t({ kind: "once", at: "2026-10-30T04:00:00.000Z" }))).toMatch(/^once, Oct 30, 2026.+9:00/);
    expect(en(t({ kind: "watch", url: "https://e.com/", intervalMinutes: 60 }))).toBe("every 60 min: https://e.com/");
    expect(en(t({ kind: "event" }))).toBe("on a webhook");
  });

  const t = (over: Partial<Trigger>) => ({ id: "t", name: "n", prompt: "p", agentId: "a", enabled: true, maxRunsPerDay: 24, createdAt: "", updatedAt: "", createdBy: "user", state: {}, ...over }) as Trigger;
  const words = (l: Locale) => (x: Trigger) => whenText(x, tr(l), l, "UTC");

  it("joins a trigger's other conditions to its kind's with or, each with its idle time", () => {
    const daily = t({ kind: "schedule", cron: "0 9 * * *", on: [{ type: "hub.started", idleMinutes: 1440 }] });
    expect(words("en")(daily)).toBe("every day at 09:00, or when Piomio starts or the computer wakes (if not run for 1 day)");
    expect(words("ru")(daily)).toBe("каждый день в 09:00, или когда Piomio запускается или компьютер просыпается (если не запускался 1 день)");
    const two = t({ kind: "schedule", cron: "0 * * * *", on: [{ type: "hub.task.failed" }, { type: "demo.item", idleMinutes: 90 }] });
    expect(words("en")(two)).toBe("every hour, or when a task fails, or when demo.item arrives (if not run for 90 minutes)");
  });

  it("says the idle time in the largest whole unit", () => {
    const idle = (n: number, l: Locale = "en") => words(l)(t({ kind: "event", on: [{ type: "hub.started", idleMinutes: n }] }));
    expect(idle(1)).toContain("(if not run for 1 minute)");
    expect(idle(90)).toContain("(if not run for 90 minutes)");
    expect(idle(60)).toContain("(if not run for 1 hour)");
    expect(idle(120)).toContain("(if not run for 2 hours)");
    expect(idle(2880)).toContain("(if not run for 2 days)");
    expect(idle(1500)).toContain("(if not run for 25 hours)");
    expect(idle(120, "ru")).toContain("(если не запускался 2 часа)");
    expect(idle(7200, "ru")).toContain("(если не запускался 5 дней)");
    expect(idle(21, "ru")).toContain("(если не запускался 21 минуту)");
  });

  it("a signal trigger: its sources by their titles, the others by their types as before", () => {
    expect(words("en")(t({ kind: "signal", on: [{ type: "demo.item" }, { type: "demo.other" }] }))).toBe("When demo.item, demo.other arrives");
    expect(words("en")(t({ kind: "signal", on: [{ type: "hub.started", idleMinutes: 1440 }] }))).toBe("When Piomio starts or the computer wakes (if not run for 1 day)");
    expect(words("ru")(t({ kind: "signal", on: [{ type: "hub.started" }, { type: "hub.task.failed" }] }))).toBe("Когда Piomio запускается или компьютер просыпается, или когда задача не удалась");
  });

  it("takes a title the translator answers with its key for no title", () => {
    // The hub's translator answers a missing key with the key under its own prefix.
    const prefixed = (key: string, params?: Record<string, string | number>) => format(catalog("en")[`triggers.${key}`] ?? `triggers.${key}`, params, "en");
    expect(whenText(t({ kind: "event", on: [{ type: "demo.item" }] }), prefixed, "en", "UTC")).toBe("on a webhook, or when demo.item arrives");
  });
});
