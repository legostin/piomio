import { afterEach, describe, expect, it, vi } from "vitest";
import { tabTarget, trapFocus } from "./focus";

describe("tabTarget", () => {
  const [a, b, c] = ["a", "b", "c"];
  it("wraps at the ends and leaves the middle to the browser", () => {
    expect(tabTarget([a, b, c], c, { shift: false, inside: true })).toBe(a);
    expect(tabTarget([a, b, c], a, { shift: true, inside: true })).toBe(c);
    expect(tabTarget([a, b, c], b, { shift: false, inside: true })).toBeUndefined();
    expect(tabTarget([a, b, c], b, { shift: true, inside: true })).toBeUndefined();
    expect(tabTarget([a, b, c], a, { shift: false, inside: true })).toBeUndefined();
  });
  it("goes back from the dialog itself to its last control", () => {
    expect(tabTarget([a, b, c], "panel", { shift: true, inside: true, onRoot: true })).toBe(c);
    expect(tabTarget([a, b, c], "panel", { shift: false, inside: true, onRoot: true })).toBeUndefined();
  });
  it("brings focus in from the page behind", () => {
    expect(tabTarget([a, b, c], "behind", { shift: false, inside: false })).toBe(a);
    expect(tabTarget([a, b, c], "behind", { shift: true, inside: false })).toBe(c);
    expect(tabTarget([a], a, { shift: false, inside: true })).toBe(a);
  });
  it("has nowhere to send it in a dialog with nothing to focus", () => {
    expect(tabTarget([], null, { shift: false, inside: false })).toBeUndefined();
  });
});

describe("trapFocus", () => {
  afterEach(() => vi.unstubAllGlobals());

  /** A dialog with three controls (the second hidden) and the page behind it. */
  function scene(active: "first" | "hidden" | "last" | "behind" | "menu" | "root") {
    const el = (shown = true, layer?: unknown) => ({ focus: vi.fn(), getClientRects: () => (shown ? [{}] : []), closest: () => layer ?? null });
    const controls = { first: el(), hidden: el(false), last: el() };
    const outside = { behind: el(), menu: el(true, {}) };
    const inside = new Set<unknown>(Object.values(controls));
    const root = { focus: vi.fn(), querySelectorAll: () => Object.values(controls), contains: (x: unknown) => x === root || inside.has(x) };
    const all = { ...controls, ...outside, root };
    vi.stubGlobal("document", { activeElement: all[active] });
    const key = (shiftKey: boolean) => ({ shiftKey, preventDefault: vi.fn() });
    return { root: root as unknown as HTMLElement, controls, key };
  }

  it("keeps Tab inside: from the last control to the first, and back", () => {
    const s = scene("last");
    const e = s.key(false);
    trapFocus(e as unknown as KeyboardEvent, s.root);
    expect(s.controls.first.focus).toHaveBeenCalled();
    expect(e.preventDefault).toHaveBeenCalled();

    const back = scene("first");
    const shift = back.key(true);
    trapFocus(shift as unknown as KeyboardEvent, back.root);
    expect(back.controls.last.focus).toHaveBeenCalled();
    expect(back.controls.hidden.focus).not.toHaveBeenCalled();
    expect(shift.preventDefault).toHaveBeenCalled();
  });

  it("takes focus back from the page behind, and leaves a menu or dialog above alone", () => {
    const behind = scene("behind");
    const e = behind.key(false);
    trapFocus(e as unknown as KeyboardEvent, behind.root);
    expect(behind.controls.first.focus).toHaveBeenCalled();

    const menu = scene("menu");
    const e2 = menu.key(false);
    trapFocus(e2 as unknown as KeyboardEvent, menu.root);
    expect(menu.controls.first.focus).not.toHaveBeenCalled();
    expect(e2.preventDefault).not.toHaveBeenCalled();
  });

  it("does not touch a Tab that stays inside", () => {
    const s = scene("first");
    const e = s.key(false);
    trapFocus(e as unknown as KeyboardEvent, s.root);
    expect(e.preventDefault).not.toHaveBeenCalled();
    expect(s.controls.last.focus).not.toHaveBeenCalled();
  });

  it("goes from the dialog itself back to its last control", () => {
    const s = scene("root");
    const e = s.key(true);
    trapFocus(e as unknown as KeyboardEvent, s.root);
    expect(s.controls.last.focus).toHaveBeenCalled();
  });
});
