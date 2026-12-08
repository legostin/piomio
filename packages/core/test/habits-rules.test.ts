// The rules of a habit (habits/rules.ts): the person's local time, which requests look alike, when requests are a
// repeat, and when they come at one time of day.
import { describe, expect, it } from "vitest";
import { alike, distinctAsks, isRepeat, localParts, sameAsSample, scheduleProposal } from "../src/habits/rules.ts";

describe("local time", () => {
  it("reads local time in the person's timezone", () => {
    expect(localParts(new Date("2026-12-04T19:30:00Z"), "Asia/Almaty")).toEqual({ day: "2026-12-05", minute: 30, weekday: 6 });
  });

  it("keeps a request just before midnight on its own local day", () => {
    expect(localParts(new Date("2026-12-06T18:59:00Z"), "Asia/Almaty")).toEqual({ day: "2026-12-06", minute: 1439, weekday: 7 });
    expect(localParts(new Date("2026-12-06T19:00:00Z"), "Asia/Almaty")).toEqual({ day: "2026-12-07", minute: 0, weekday: 1 });
  });

  it("falls back to UTC for a timezone it does not know", () => {
    expect(localParts(new Date("2026-12-04T19:30:00Z"), "Mars/Olympus")).toEqual({ day: "2026-12-04", minute: 1170, weekday: 5 });
    expect(localParts(new Date("2026-12-04T19:30:00Z"), "")).toEqual({ day: "2026-12-04", minute: 1170, weekday: 5 });
  });
});

describe("likeness", () => {
  const e = (text: string, goals: string[] = []) => ({ text, goals });

  it("is generous about likeness and leaves the judging to the agent", () => {
    expect(alike("как там на дорогах домой", e("пробки до дома"))).toBe(true);
    expect(alike("сколько ехать домой", e("пробки до дома"))).toBe(true);
    expect(alike("что с дорогой", e("пробки до дома", ["Check the road home: дорога, пробки"]))).toBe(true);
    expect(alike("напиши письмо Анне", e("пробки до дома"))).toBe(false);
  });

  it("is not fooled by a long errand goal: the person's words alone still count", () => {
    const goal = "Open the map, build the route from the office to the house, read the travel time and the jammed streets";
    expect(alike("пробки до дома и где стоит Аль-Фараби сегодня", e("пробки до дома", [goal]))).toBe(true);
  });

  it("finds nothing alike in a text with no content words", () => {
    expect(alike("да", e("пробки до дома"))).toBe(false);
    expect(alike("пробки до дома", e(""))).toBe(false);
  });

  it("is strict about a refused habit's sample", () => {
    expect(sameAsSample("пробки до дома сейчас", ["пробки до дома"])).toBe(true);
    expect(sameAsSample("как там на дорогах домой", ["пробки до дома"])).toBe(false);
    expect(sameAsSample("пробки до дома", [])).toBe(false);
    expect(sameAsSample("новости за день", ["пробки до дома", "какие новости за день"])).toBe(true);
  });
});

describe("the count", () => {
  const at = (iso: string, conversationId = "c") => ({ conversationId, at: iso, day: iso.slice(0, 10) });

  it("counts a re-ask within minutes once", () => {
    expect(isRepeat([at("2026-12-01T10:00:00Z"), at("2026-12-01T10:05:00Z"), at("2026-12-01T10:12:00Z")])).toBe(false);
    expect(isRepeat([at("2026-12-01T10:00:00Z"), at("2026-12-01T14:00:00Z")])).toBe(false);
    expect(isRepeat([at("2026-12-01T10:00:00Z"), at("2026-12-01T14:00:00Z"), at("2026-12-01T19:00:00Z")])).toBe(true);
    expect(isRepeat([at("2026-12-01T10:00:00Z"), at("2026-12-02T10:00:00Z")])).toBe(true);
  });

  it("keeps the earliest of a run of re-asks, whatever order they come in", () => {
    const kept = distinctAsks([at("2026-12-01T10:12:00Z"), at("2026-12-01T10:00:00Z"), at("2026-12-01T10:05:00Z"), at("2026-12-01T10:40:00Z")]);
    expect(kept.map((e) => e.at)).toEqual(["2026-12-01T10:00:00Z", "2026-12-01T10:40:00Z"]);
  });

  it("does not join re-asks of different conversations", () => {
    expect(distinctAsks([at("2026-12-01T10:00:00Z", "c1"), at("2026-12-01T10:05:00Z", "c2")])).toHaveLength(2);
  });

  it("does not take a re-ask across midnight for a second day", () => {
    const late = { conversationId: "c", at: "2026-12-01T18:55:00Z", day: "2026-12-01" };
    const next = { conversationId: "c", at: "2026-12-01T19:05:00Z", day: "2026-12-02" };
    expect(isRepeat([late, next])).toBe(false);
  });

  it("is not a repeat with one request or none", () => {
    expect(isRepeat([])).toBe(false);
    expect(isRepeat([at("2026-12-01T10:00:00Z")])).toBe(false);
  });
});

describe("the schedule", () => {
  const e = (day: string, minute: number, weekday: number) => ({ day, minute, weekday });

  it("proposes a schedule only for three days inside one hour", () => {
    expect(scheduleProposal([e("2026-12-01", 1100, 2), e("2026-12-02", 1115, 3), e("2026-12-03", 1124, 4)])).toEqual({
      time: "18:35",
      days: "weekdays",
      cron: "35 18 * * 1-5",
    });
    expect(scheduleProposal([e("2026-12-04", 540, 5), e("2026-12-05", 545, 6), e("2026-12-06", 550, 7)])?.days).toBe("daily");
    expect(scheduleProposal([e("2026-12-01", 1100, 2), e("2026-12-01", 1110, 2), e("2026-12-02", 1115, 3)])).toBeUndefined();
    expect(scheduleProposal([e("2026-12-01", 600, 2), e("2026-12-02", 700, 3), e("2026-12-03", 800, 4)])).toBeUndefined();
  });

  it("writes every day as a cron for all days", () => {
    expect(scheduleProposal([e("2026-12-04", 540, 5), e("2026-12-05", 545, 6), e("2026-12-06", 550, 7)])).toEqual({
      time: "09:05",
      days: "daily",
      cron: "5 9 * * *",
    });
  });

  it("takes the hour that holds the most requests and ignores the stray ones", () => {
    const p = scheduleProposal([
      e("2026-11-30", 480, 1),
      e("2026-12-01", 1100, 2),
      e("2026-12-02", 1110, 3),
      e("2026-12-03", 1120, 4),
      e("2026-12-05", 700, 6),
    ]);
    expect(p).toEqual({ time: "18:30", days: "weekdays", cron: "30 18 * * 1-5" });
  });

  it("does not wrap past midnight, and never proposes 24:00", () => {
    expect(scheduleProposal([e("2026-12-01", 1430, 2), e("2026-12-02", 5, 3), e("2026-12-03", 10, 4)])).toBeUndefined();
    expect(scheduleProposal([e("2026-12-01", 1438, 2), e("2026-12-02", 1439, 3), e("2026-12-03", 1439, 4)])?.time).toBe("23:55");
  });
});
