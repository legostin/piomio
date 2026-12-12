// A switcher: a list of tabs and one panel per tab, one panel on screen at a time (the flows under the first screen,
// the hub's mechanisms). Every panel is in the prerendered page, for search engines and for a reader without scripts,
// who sees them all one under another; with scripts the page hides the ones not chosen (styles.css,
// `[role="tabpanel"][data-inactive]`). The keyboard works as in any tab list: Tab reaches the chosen tab, the arrows,
// Home and End move the choice (a list may lie in a row on a phone and in a column on a wide screen, so both pairs of
// arrows work).

import { useEffect, useRef, useState, type KeyboardEvent } from "react";

export function useTabs<T extends string>(name: string, ids: readonly T[]) {
  const [active, setActive] = useState<T>(ids[0]);
  const list = useRef<HTMLDivElement>(null);
  const tabOf = (id: T) => list.current?.querySelector<HTMLElement>(`[data-tab="${id}"]`);

  // Keep the chosen tab in sight where the list scrolls sideways (phones).
  useEffect(() => {
    const row = list.current;
    const el = tabOf(active);
    if (el && row && row.scrollWidth > row.clientWidth) row.scrollTo({ left: el.offsetLeft - row.clientWidth / 2 + el.clientWidth / 2, behavior: "smooth" });
  }, [active]);

  const onKeyDown = (e: KeyboardEvent) => {
    const at = ids.indexOf(active);
    const last = ids.length - 1;
    let to = -1;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") to = at === last ? 0 : at + 1;
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") to = at === 0 ? last : at - 1;
    else if (e.key === "Home") to = 0;
    else if (e.key === "End") to = last;
    if (to < 0) return;
    e.preventDefault();
    setActive(ids[to]);
    tabOf(ids[to])?.focus();
  };

  return {
    active,
    /** For the element that holds the tabs. */
    list: { ref: list, role: "tablist" as const, onKeyDown },
    /** For a tab's button. */
    tab: (id: T) => ({
      type: "button" as const,
      role: "tab" as const,
      id: `${name}-tab-${id}`,
      "data-tab": id,
      "aria-selected": id === active,
      "aria-controls": `${name}-panel-${id}`,
      tabIndex: id === active ? 0 : -1,
      onClick: () => setActive(id),
    }),
    /** For a tab's panel. */
    panel: (id: T) => ({
      role: "tabpanel" as const,
      id: `${name}-panel-${id}`,
      "aria-labelledby": `${name}-tab-${id}`,
      "data-inactive": id === active ? undefined : "",
    }),
  };
}
