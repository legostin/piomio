import { describe, expect, it } from "vitest";
import { atThePage, PRESENCE_BEAT_MS, PRESENCE_IDLE_MS, presenceDue } from "./presence";

const T0 = Date.parse("2026-12-12T10:00:00Z");

describe("whether somebody is at the page", () => {
  const page = (over: Partial<Parameters<typeof atThePage>[0]> = {}) => ({ visible: true, focused: true, lastInput: T0, ...over });

  it("takes a visible page in a focused window that had input in the last three minutes", () => {
    expect(PRESENCE_IDLE_MS).toBe(3 * 60_000);
    expect(atThePage(page(), T0)).toBe(true);
    expect(atThePage(page(), T0 + PRESENCE_IDLE_MS - 1)).toBe(true);
  });

  it("stops after three minutes with no pointer, key, touch or scroll, though the window stays in front", () => {
    expect(atThePage(page(), T0 + PRESENCE_IDLE_MS)).toBe(false);
    expect(atThePage(page(), T0 + 8 * 3600_000)).toBe(false);
    // The next input brings it back at once.
    expect(atThePage(page({ lastInput: T0 + 8 * 3600_000 }), T0 + 8 * 3600_000 + 5)).toBe(true);
  });

  it("is never true for a hidden page or a window that is not in front, however fresh the input", () => {
    expect(atThePage(page({ visible: false }), T0)).toBe(false);
    expect(atThePage(page({ focused: false }), T0)).toBe(false);
  });
});

describe("when the page tells the hub", () => {
  it("says a change at once, either way", () => {
    expect(presenceDue({ claim: true, told: false, toldAt: T0, now: T0 + 1 })).toBe(true);
    expect(presenceDue({ claim: false, told: true, toldAt: T0, now: T0 + 1 })).toBe(true);
    // Nothing was said yet (a new page): it is said.
    expect(presenceDue({ claim: false, told: undefined, toldAt: 0, now: T0 })).toBe(true);
    expect(presenceDue({ claim: true, told: undefined, toldAt: 0, now: T0 })).toBe(true);
  });

  it("repeats a standing claim every minute, so the hub can let a page that went silent lapse", () => {
    expect(PRESENCE_BEAT_MS).toBeLessThan(PRESENCE_IDLE_MS);
    expect(presenceDue({ claim: true, told: true, toldAt: T0, now: T0 + PRESENCE_BEAT_MS - 1 })).toBe(false);
    expect(presenceDue({ claim: true, told: true, toldAt: T0, now: T0 + PRESENCE_BEAT_MS })).toBe(true);
  });

  it("does not repeat that nobody is there", () => {
    expect(presenceDue({ claim: false, told: false, toldAt: T0, now: T0 + 10 * PRESENCE_BEAT_MS })).toBe(false);
  });
});
