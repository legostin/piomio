// Keeping the keyboard inside a dialog: Tab walks its controls and comes round, instead of leaving for the page behind.

/** What Tab stops at. */
const TABBABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), video[controls], audio[controls], [contenteditable="true"], [tabindex]:not([tabindex="-1"])';
/** Layers that open over a dialog and keep the keyboard themselves: a dialog under one of them leaves focus there. */
const LAYERS = '[role="dialog"], [role="menu"]';

/**
 * Where a Tab press must put focus so that it stays among `items` (a dialog's controls, in order), or undefined when
 * the browser's own move stays inside. `inside`: focus is in the dialog now; `onRoot`: on the dialog itself, not on a
 * control (where a dialog puts it as it opens).
 */
export function tabTarget<T>(items: readonly T[], active: unknown, o: { shift: boolean; inside: boolean; onRoot?: boolean }): T | undefined {
  if (!items.length) return undefined;
  const first = items[0];
  const last = items[items.length - 1];
  if (!o.inside) return o.shift ? last : first;
  if (o.shift && (active === first || o.onRoot)) return last;
  if (!o.shift && active === last) return first;
  return undefined;
}

/**
 * Tab stays inside `root` (call it for a Tab keydown). `selector`: what counts as a control there; `layers`: focus
 * inside one of these outside `root` is another layer's (a menu or a dialog opened over this one) and is left alone;
 * null: focus anywhere outside comes back.
 */
export function trapFocus(e: KeyboardEvent, root: HTMLElement | null, o: { selector?: string; layers?: string | null } = {}): void {
  if (!root) return;
  const active = document.activeElement;
  const inside = root.contains(active);
  const layers = o.layers === undefined ? LAYERS : o.layers;
  if (!inside && layers && active?.closest(layers)) return;
  const items = [...root.querySelectorAll<HTMLElement>(o.selector ?? TABBABLE)].filter((el) => el.getClientRects().length > 0);
  const to = tabTarget(items, active, { shift: e.shiftKey, inside, onRoot: active === root });
  if (!to) return;
  e.preventDefault();
  to.focus();
}
