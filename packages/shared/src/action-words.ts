// Words of actions with consequences, in English and Russian: the names of controls ("Buy", "Send", "Delete") that
// an agent may press only with the person's yes. The agents' browser and computer use both read them.
// Russian stems are written as \u escapes (source files outside the locale catalogs stay ASCII/English).

/** A lowercase Cyrillic letter. JS \b is ASCII-only, so Cyrillic words end with a "no letter follows" lookahead. */
export const CYR_LETTER = "[\\u0430-\\u044f\\u0451]";
export const CYR_END = `(?!${CYR_LETTER})`;

/** Verbs and nouns of consequential actions in English: matched as whole words, case-insensitively. */
export const EN_ACTIONS = [
  "buy",
  "purchase",
  "pay",
  "checkout",
  "check\\s*out",
  "order",
  "place\\s+(?:your\\s+)?order",
  "send",
  "submit",
  "confirm",
  "delete",
  // Not filter chips or a shopping cart: those are undone with a click.
  "remove(?!\\s+(?:all\\s+)?(?:filters?|tags?|selection|from\\s+(?:the\\s+|my\\s+)?(?:cart|basket|bag|wishlist|favou?rites)))",
  "erase",
  "destroy",
  "discard",
  "publish",
  "post",
  "tweet",
  "retweet",
  "repost",
  "transfer",
  "withdraw",
  "deposit",
  "top\\s*up",
  "sell",
  "bid",
  "donate",
  "subscribe",
  "unsubscribe",
  "book",
  "reserve",
  "approve",
  "vote",
  "deactivate",
  // "Sign the petition", "Sign and send"; not "Sign in", "Sign up", "Sign out".
  "sign(?![\\s-]*(?:in|up|out|on|off)\\b)",
  "apply\\s+(?:now|for)",
  "close\\s+(?:my\\s+|your\\s+|the\\s+)?account",
  "empty\\s+(?:the\\s+)?(?:trash|bin)",
];

/**
 * The same in Russian, as stems. In order: kupit'/kupite/kupi (buy; not "kupon", coupon), pokupk- (purchase),
 * oplat- (pay), zakaz (order; not "zakazy", "my orders"), oformit'/oformite/oformlenie (check out), otprav- (send),
 * podtverd- (confirm), udalit'/udalite/udalenie/udali (delete; not "udalyonnyj", remote), steret' (erase),
 * unichtozh- (destroy), opublik-/publik- (publish), razmestit'/razmestite (post an ad), perevest-/perived- (transfer),
 * pozhertv- (donate), podpisat'/podpisk- (sign, subscribe), otpis- (unsubscribe), bronir- (book), spisat (charge),
 * prodat'/prodajte (sell), vyvesti (withdraw), popolnit'/popolnite (top up), zapisat'sya (sign up for an appointment),
 * podat'/ostavit' zayavk- (file an application), progolosova- (vote), sdelat' stavk- (place a bid),
 * otmenit' bron'/zapis' (cancel a booking), zakryt' schyot/akkaunt (close an account), deaktiv- (deactivate),
 * ochistit' korzin- (empty the trash).
 */
export const RU_ACTIONS = [
  `\\u043a\\u0443\\u043f(?:\\u0438\\u0442\\u044c|\\u0438\\u0442\\u0435|\\u0438)${CYR_END}`,
  "\\u043f\\u043e\\u043a\\u0443\\u043f\\u043a",
  "\\u043e\\u043f\\u043b\\u0430\\u0442",
  "\\u0437\\u0430\\u043a\\u0430\\u0437(?!\\u044b|\\u043e\\u0432|\\u0430\\u043c|\\u0430\\u0445)",
  "\\u043e\\u0444\\u043e\\u0440\\u043c(?:\\u0438\\u0442\\u044c|\\u0438\\u0442\\u0435|\\u043b\\u0435\\u043d\\u0438)",
  "\\u043e\\u0442\\u043f\\u0440\\u0430\\u0432",
  "\\u043f\\u043e\\u0434\\u0442\\u0432\\u0435\\u0440\\u0434",
  `\\u0443\\u0434\\u0430\\u043b(?:\\u0438\\u0442\\u044c|\\u0438\\u0442\\u0435|\\u0435\\u043d\\u0438|\\u0438${CYR_END})`,
  "\\u0441\\u0442\\u0435\\u0440\\u0435\\u0442\\u044c",
  "\\u0443\\u043d\\u0438\\u0447\\u0442\\u043e\\u0436",
  "\\u043f\\u0443\\u0431\\u043b\\u0438\\u043a",
  "\\u0440\\u0430\\u0437\\u043c\\u0435\\u0441\\u0442\\u0438(?:\\u0442\\u044c|\\u0442\\u0435)",
  "\\u043f\\u0435\\u0440\\u0435\\u0432\\u0435\\u0441\\u0442",
  "\\u043f\\u0435\\u0440\\u0435\\u0432\\u0435\\u0434",
  "\\u043f\\u043e\\u0436\\u0435\\u0440\\u0442\\u0432",
  "\\u043f\\u043e\\u0434\\u043f\\u0438\\u0441(?:\\u0430\\u0442|\\u043a)",
  "\\u043e\\u0442\\u043f\\u0438\\u0441",
  "\\u0431\\u0440\\u043e\\u043d\\u0438\\u0440",
  "\\u0441\\u043f\\u0438\\u0441\\u0430\\u0442",
  `\\u043f\\u0440\\u043e\\u0434\\u0430(?:\\u0442\\u044c|\\u0439\\u0442\\u0435)${CYR_END}`,
  "\\u0432\\u044b\\u0432\\u0435\\u0441\\u0442\\u0438",
  "\\u043f\\u043e\\u043f\\u043e\\u043b\\u043d\\u0438(?:\\u0442\\u044c|\\u0442\\u0435)",
  "\\u0437\\u0430\\u043f\\u0438\\u0441\\u0430\\u0442\\u044c\\u0441\\u044f",
  "(?:\\u043f\\u043e\\u0434\\u0430\\u0442\\u044c|\\u043e\\u0441\\u0442\\u0430\\u0432\\u0438\\u0442\\u044c)\\s+\\u0437\\u0430\\u044f\\u0432\\u043a",
  "\\u043f\\u0440\\u043e\\u0433\\u043e\\u043b\\u043e\\u0441\\u043e\\u0432\\u0430",
  "\\u0441\\u0434\\u0435\\u043b\\u0430\\u0442\\u044c\\s+\\u0441\\u0442\\u0430\\u0432\\u043a",
  "\\u043e\\u0442\\u043c\\u0435\\u043d\\u0438\\u0442\\u044c\\s+(?:\\u0431\\u0440\\u043e\\u043d|\\u0437\\u0430\\u043f\\u0438\\u0441)",
  "\\u0437\\u0430\\u043a\\u0440\\u044b\\u0442\\u044c\\s+(?:\\u0441\\u0447[\\u0435\\u0451]\\u0442|\\u0430\\u043a\\u043a\\u0430\\u0443\\u043d\\u0442)",
  "\\u0434\\u0435\\u0430\\u043a\\u0442\\u0438\\u0432",
  "\\u043e\\u0447\\u0438\\u0441\\u0442\\u0438\\u0442\\u044c\\s+\\u043a\\u043e\\u0440\\u0437\\u0438\\u043d",
];

/** Labels (accessible name, text, value, title) of buttons / controls that perform an external action. */
export const ACTION_LABEL_RE = new RegExp(`\\b(?:${EN_ACTIONS.join("|")})\\b|${RU_ACTIONS.join("|")}`, "iu");

/**
 * Does the label the user approved (from a snapshot, possibly cut with "…" at 80 characters, possibly quoted)
 * still name the element? Case and spacing do not matter.
 */
export function sameLabel(approved: string, actual: string): boolean {
  const norm = (s: string) =>
    String(s ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/^["'«“„]+|["'»”]+$/g, "")
      .trim()
      .toLowerCase();
  const a = norm(approved);
  const b = norm(actual);
  if (a === b) return true;
  const cutA = a.endsWith("…") ? a.slice(0, -1).trimEnd() : undefined;
  const cutB = b.endsWith("…") ? b.slice(0, -1).trimEnd() : undefined;
  // Only labels a snapshot itself cut (80 characters): a short "Pay…" must not stand for "Pay $500".
  if (cutA && cutA.length >= 60 && b.startsWith(cutA)) return true;
  if (cutB && cutB.length >= 60 && a.startsWith(cutB)) return true;
  return false;
}
