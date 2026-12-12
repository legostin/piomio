import { describe, expect, it } from "vitest";
import { changedKeys, hasUnsaved } from "./settings-form";

describe("the Settings form", () => {
  const hub = { timezone: "Europe/Lisbon", quietHours: { start: "23:00", end: "08:00" }, notifyRatePerHour: 4 };

  it("names the fields that differ", () => {
    expect(changedKeys(hub, { ...hub })).toEqual([]);
    expect(changedKeys(hub, { ...hub, quietHours: { start: "22:00", end: "08:00" } })).toEqual(["quietHours"]);
  });

  it("has something unsaved when a field changed or a number is being typed", () => {
    expect(hasUnsaved(hub, { ...hub }, { notifyRatePerHour: "4" })).toBe(false);
    expect(hasUnsaved(hub, { ...hub, timezone: "UTC" }, { notifyRatePerHour: "4" })).toBe(true);
    expect(hasUnsaved(hub, { ...hub }, { notifyRatePerHour: "12" })).toBe(true);
    expect(hasUnsaved(hub, { ...hub }, { notifyRatePerHour: "" })).toBe(true);
  });
});
