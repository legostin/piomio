// What an agent may not do in an app without the person's yes: press a control, choose a menu item or press a key
// that sends, deletes, pays or publishes. Such steps go through computer_submit, whose card names the control.
// Pure: the tools ask the app what is there and decide here.

import type { ComputerKeyInfo } from "@piomio/shared";
import { ACTION_LABEL_RE } from "@piomio/shared";

/**
 * Words of actions an app's own menus and buttons use, beside the shared list: the trash, the session, the system.
 * Russian stems as \u escapes: "v korzinu" (to the trash), "zavershit' seans" (log out), "vyklyuchit'" (shut down),
 * "perezagruz-" (restart), "sbrosit'" (reset).
 */
const APP_ACTION_RE =
  /\b(?:move\s+to\s+(?:the\s+)?(?:trash|bin)|log\s*out|shut\s*down|restart|uninstall|reset)\b|в\s+корзину|завершить\s+сеанс|выключить|перезагруз|сбросить/iu;

/** The roles whose press does something: a row or a field is picked or filled, not "done". */
const ACTING_ROLES = new Set(["button", "link", "menu item", "menu", "menu button", "popup"]);

/** Is this the name of a control that acts with consequences? */
export function actionLabel(name: string): boolean {
  const n = String(name ?? "");
  return ACTION_LABEL_RE.test(n) || APP_ACTION_RE.test(n);
}

/** Does pressing a control of this role and name need the person's yes? */
export function pressNeedsSubmit(role: string, name: string): boolean {
  return ACTING_ROLES.has(role) && actionLabel(name);
}

/** Return or Enter, with or without modifiers. */
export function isReturn(keys: string): boolean {
  const key = String(keys ?? "").trim().toLowerCase().split("+").pop()?.trim();
  return key === "enter" || key === "return";
}

/**
 * Return says "do it" to whatever has the keyboard: it sends a message, confirms a dialog. It is a plain key only in a
 * search field, in an open or save panel, or when the window's default button is no action ("OK", "Save").
 */
export function returnNeedsSubmit(keys: string, info: Pick<ComputerKeyInfo, "defaultButton" | "focus">): boolean {
  if (!isReturn(keys)) return false;
  if (info.focus.search || info.focus.panel) return false;
  if (info.defaultButton) return actionLabel(info.defaultButton);
  return true;
}

/** The last title of a menu path ("Message > Send" → "Send"). */
export function lastTitle(path: string | string[] | undefined): string {
  const parts = Array.isArray(path) ? path : String(path ?? "").split(" > ");
  return (parts[parts.length - 1] ?? "").trim();
}

/** A shortcut that stands for an action-named menu item (⌘↩ "Send", ⌘⌫ "Move to Trash"). */
export function shortcutNeedsSubmit(info: Pick<ComputerKeyInfo, "menuItem">): boolean {
  return !!info.menuItem && actionLabel(lastTitle(info.menuItem));
}

/** What a refused step is told: the exact call that asks the person. */
export function submitHint(how: string, label: string, app: string): string {
  return (
    `"${label}" acts with consequences: it only runs through computer_submit, after the person approves it on a card that names the control and the app. ` +
    `Call computer_submit {${how}, "label": ${JSON.stringify(label)}, "app": ${JSON.stringify(app)}, "description": "<what it does, for the person>"}.`
  );
}

/**
 * Is `amount` among the numbers the window shows? Digits are compared whatever the grouping ("2 400,00", "2,400.00"):
 * an agent may not make an amount up for a pre-approved step.
 */
export function amountInText(text: string, amount: number): boolean {
  if (!Number.isFinite(amount) || amount < 0) return false;
  const cents = Math.round(amount * 100);
  for (const m of String(text ?? "").matchAll(/\d[\d\s.,  ]*\d|\d/g)) {
    const raw = m[0].replace(/[\s  ]/g, "");
    // The last separator followed by one or two digits is the decimal point; any other is grouping.
    const dec = /[.,](\d{1,2})$/.exec(raw);
    const whole = (dec ? raw.slice(0, dec.index) : raw).replace(/[.,]/g, "");
    if (!/^\d+$/.test(whole)) continue;
    const value = Number(whole) * 100 + (dec ? Number(dec[1].padEnd(2, "0")) : 0);
    if (value === cents) return true;
  }
  return false;
}
