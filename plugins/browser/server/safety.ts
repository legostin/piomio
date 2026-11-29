// What counts as an action with consequences. The regex sources are passed into the page script (PAGE_RULES),
// which classifies elements: form submit controls, labels like "Buy", "Send", "Delete" in English or Russian,
// identifiers like id="placeYourOrder", links that act (…/delete, data-method="delete") and controls the site itself
// confirms (data-confirm, onclick="confirm(…)"). Such elements only run through browser_submit, which the user approves.
// Russian stems are written as \u escapes (source files outside the locale catalogs stay ASCII/English).

import { ACTION_LABEL_RE, CYR_END as END, sameLabel } from "@piomio/shared";

export { ACTION_LABEL_RE, sameLabel };

/**
 * Plain navigation links are only blocked for destructive / unsubscribe actions (GET links that do things), and only
 * when the link text is short like a command ("Delete", "Unsubscribe"), not an article title that mentions deleting.
 * Russian stems: udal- (delete), otpis- (unsubscribe), deaktiv- (deactivate), unichtozh- (destroy).
 */
export const LINK_ACTION_LABEL_RE = new RegExp(
  `\\b(?:delete|remove|erase|destroy|unsubscribe|deactivate)\\b|${[
    `\\u0443\\u0434\\u0430\\u043b(?:\\u0438\\u0442\\u044c|\\u0438\\u0442\\u0435|\\u0435\\u043d\\u0438|\\u0438${END})`,
    "\\u043e\\u0442\\u043f\\u0438\\u0441",
    "\\u0434\\u0435\\u0430\\u043a\\u0442\\u0438\\u0432",
    "\\u0443\\u043d\\u0438\\u0447\\u0442\\u043e\\u0436",
  ].join("|")}`,
  "iu",
);

/** Longest link text (in words) still read as a command; longer texts are titles of pages about the action. */
export const LINK_COMMAND_MAX_WORDS = 6;

/** A path segment or an action parameter of a link that acts when opened: /items/5/delete, ?action=unsubscribe. */
export const LINK_ACTION_PATH_RE = /^(?:delete|remove|erase|destroy|unsubscribe|deactivate|opt-?out|cancel-subscription)$/i;

/**
 * Identifiers of controls (id, name, data-testid, formaction…), split into words first ("placeYourOrder1" →
 * "place Your Order"). Narrower than the label list: identifiers like "post-card" or "submit-btn" are everywhere.
 */
export const ACTION_HINT_RE =
  /\b(?:buy|purchase|checkout|check\s*out|place\s+(?:your\s+)?order|(?:submit|confirm|complete)\s+(?:your\s+)?order|order\s+now|pay|(?:make|submit|confirm)\s+payment|delete|destroy|erase|transfer|withdraw|publish|tweet|send|donate|subscribe|unsubscribe)\b/i;

/**
 * Forms where "Continue" / "Next" moves money or commits an order, even on a plain type="button" (JS wizards):
 * checked against the form's id, name, class, action and label. Russian: oplat- (payment), zakaz (order),
 * oformlen- (checkout), platyozh/platezh (payment), perevod (transfer).
 */
export const CHECKOUT_FORM_RE =
  /\b(?:checkout|check\s*out|payment|pay|billing|purchase|order|transfer|donat\w*|subscri\w*|booking|reserv\w*)\b|оплат|заказ|оформлен|плат[её]ж|перевод/iu;

/** Labels that move a form on: in a checkout-like form they may commit it. Russian: dalee, prodolzhit', zavershit', gotovo, ok. */
export const PROCEED_LABEL_RE = new RegExp(
  `^[\\s\\p{P}\\p{S}]*(?:(?:continue|next|proceed|complete|finish|done|ok)\\b|(?:${[
    "\\u0434\\u0430\\u043b\\u0435\\u0435",
    "\\u043f\\u0440\\u043e\\u0434\\u043e\\u043b\\u0436\\u0438\\u0442\\u044c",
    "\\u0437\\u0430\\u0432\\u0435\\u0440\\u0448\\u0438\\u0442\\u044c",
    "\\u0433\\u043e\\u0442\\u043e\\u0432\\u043e",
    "\\u043e\\u043a",
  ].join("|")})${END})`,
  "iu",
);

/**
 * A check a site shows instead of the page that passes by itself within seconds (Cloudflare's interstitial). Russian:
 * "browser check", "checking the browser", "running a security check".
 */
export const CHECK_PASSING_RE = new RegExp(
  [
    "just a moment",
    "performing security verification",
    "checking your browser",
    "\\u043f\\u0440\\u043e\\u0432\\u0435\\u0440\\u043a\\u0430 \\u0431\\u0440\\u0430\\u0443\\u0437\\u0435\\u0440\\u0430",
    "\\u043f\\u0440\\u043e\\u0432\\u0435\\u0440\\u044f\\u0435\\u043c \\u0431\\u0440\\u0430\\u0443\\u0437\\u0435\\u0440",
    "\\u0432\\u044b\\u043f\\u043e\\u043b\\u043d\\u0435\\u043d\\u0438\\u0435 \\u043f\\u0440\\u043e\\u0432\\u0435\\u0440\\u043a\\u0438 \\u0431\\u0435\\u0437\\u043e\\u043f\\u0430\\u0441\\u043d\\u043e\\u0441\\u0442\\u0438",
  ].join("|"),
  "iu",
);

/**
 * A captcha or "not a robot" check a person has to pass. Russian: "confirm that you are not a robot", "I'm not a robot",
 * "you are not a robot?" (Yandex), "requests from your device look automated", "suspicious traffic" (Google).
 */
export const CHECK_RE = new RegExp(
  [
    "verify you are (?:a )?human",
    "are you a robot",
    "unusual traffic from your computer",
    "\\u043f\\u043e\\u0434\\u0442\\u0432\\u0435\\u0440\\u0434\\u0438\\u0442\\u0435, \\u0447\\u0442\\u043e \\u0432\\u044b \\u043d\\u0435 \\u0440\\u043e\\u0431\\u043e\\u0442",
    "\\u044f \\u043d\\u0435 \\u0440\\u043e\\u0431\\u043e\\u0442",
    "\\u0432\\u044b \\u043d\\u0435 \\u0440\\u043e\\u0431\\u043e\\u0442\\?",
    "\\u043f\\u043e\\u0445\\u043e\\u0436\\u0438 \\u043d\\u0430 \\u0430\\u0432\\u0442\\u043e\\u043c\\u0430\\u0442\\u0438\\u0447\\u0435\\u0441\\u043a\\u0438\\u0435",
    "\\u043f\\u043e\\u0434\\u043e\\u0437\\u0440\\u0438\\u0442\\u0435\\u043b\\u044c\\u043d\\u044b\\u0439 \\u0442\\u0440\\u0430\\u0444\\u0438\\u043a",
  ].join("|"),
  "iu",
);

/**
 * A field of signing in, by its name, id, label or placeholder. Russian: login, mail, phone, password, code.
 */
export const CREDENTIAL_FIELD_RE = new RegExp(
  [
    "user(?:name)?",
    "login",
    "e-?mail",
    "phone",
    "account",
    "otp",
    "one-time",
    "code",
    "passw",
    "pin",
    "\\u043b\\u043e\\u0433\\u0438\\u043d",
    "\\u043f\\u043e\\u0447\\u0442",
    "\\u0442\\u0435\\u043b\\u0435\\u0444\\u043e\\u043d",
    "\\u043f\\u0430\\u0440\\u043e\\u043b\\u044c",
    "\\u043a\\u043e\\u0434",
  ].join("|"),
  "iu",
);

/** Creating an account rather than signing in. Russian: register, registration, create an account. */
export const SIGN_UP_RE = new RegExp(
  [
    "sign\\s*up",
    "register",
    "create\\s+(?:an\\s+|your\\s+)?account",
    "join\\s+(?:now|free|us)",
    "\\u0437\\u0430\\u0440\\u0435\\u0433\\u0438\\u0441\\u0442\\u0440",
    "\\u0440\\u0435\\u0433\\u0438\\u0441\\u0442\\u0440\\u0430\\u0446",
    "\\u0441\\u043e\\u0437\\u0434\\u0430\\u0442\\u044c\\s+(?:\\u0430\\u043a\\u043a\\u0430\\u0443\\u043d\\u0442|\\u0443\\u0447\\u0451\\u0442\\u043d\\u0443\\u044e|\\u0443\\u0447\\u0435\\u0442\\u043d\\u0443\\u044e)",
  ].join("|"),
  "iu",
);

/** Everything the page script needs to classify elements (regex sources: RegExp objects do not cross into the page). */
export const PAGE_RULES = {
  action: ACTION_LABEL_RE.source,
  link: LINK_ACTION_LABEL_RE.source,
  linkWords: LINK_COMMAND_MAX_WORDS,
  linkPath: LINK_ACTION_PATH_RE.source,
  hint: ACTION_HINT_RE.source,
  checkoutForm: CHECKOUT_FORM_RE.source,
  proceed: PROCEED_LABEL_RE.source,
  check: CHECK_RE.source,
  checkPassing: CHECK_PASSING_RE.source,
  credential: CREDENTIAL_FIELD_RE.source,
  signUp: SIGN_UP_RE.source,
};

/** Keys that activate the focused element: Enter (submits forms, sends chat messages) and Space (presses buttons). */
export function activationKey(key: string): "enter" | "space" | null {
  const last = String(key).split("+").pop() ?? "";
  if (/^(enter|numpadenter|return)$/i.test(last)) return "enter";
  if (last === " " || /^space$/i.test(last)) return "space";
  return null;
}

export interface FocusInfo {
  ref?: string;
  tag: string;
  name: string;
  editable: boolean;
  inForm: boolean;
  search: boolean;
  submit: boolean;
}

/** Enter in an editable field or a form (except search boxes) and activation of submit-like controls need browser_submit. */
export function keyNeedsSubmit(kind: "enter" | "space", f: FocusInfo): boolean {
  if (f.submit) return true;
  if (kind === "enter") return (f.editable || f.inForm) && !f.search;
  return false;
}

/** What browser_type does with text that ends with a line break, which in a field works like pressing Enter. */
export function splitTrailingNewline(text: string): { text: string; enter: boolean } {
  const m = /[\r\n]\s*$/.exec(text);
  return m ? { text: text.slice(0, m.index), enter: true } : { text, enter: false };
}


export const SUBMIT_HINT =
  "Such actions only run through browser_submit, after the user approves them on a card that shows the control's name and the site.";

/** The exact browser_submit call for a refused element, so the model does not have to guess the arguments. */
export function submitCall(ref: string | undefined, label: string, url: string): string {
  if (!ref) return `Call browser_snapshot, then browser_submit with the field's ref, its label, the current url and a description.`;
  return (
    `Call browser_submit with ref "${ref}", label ${JSON.stringify(label)}, url ${JSON.stringify(url)} and a description: ` +
    'short and exact, in the user\'s language, what will happen (e.g. "Pay for the order of 2 items, $34.00, on shop.example"). ' +
    "If the user asked for exactly this in their own words, add them as `asked`."
  );
}

/**
 * Is `amount` written on the page (browser_submit's amount, which a pre-approved limit is checked against)? Any common
 * way of writing it counts: 2400, 2 400, 2 400, 2,400, 2.400, 2400.00, 2 400,50 — a longer number does not.
 */
export function amountOnPage(text: string, amount: number): boolean {
  if (!Number.isFinite(amount) || amount < 0) return false;
  const [int, frac] = amount.toFixed(2).split(".");
  const sep = "[\\s,.'’]?";
  const groups = int.replace(/\B(?=(\d{3})+(?!\d))/g, ",").split(",");
  const cents = frac.replace(/0+$/, "");
  const tail = cents ? `[.,]${cents}0?` : "(?:[.,]00?)?";
  const re = new RegExp(`(?<![\\d.,])${groups.join(sep)}${tail}(?![\\d]|[.,]\\d)`);
  return re.test(String(text ?? "").replace(/[   ]/g, " "));
}
