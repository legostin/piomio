// Text helpers for capture and recall: word stems (English and Russian, crude but language-free), overlap, headlines,
// and the two guards — secrets never enter memory, sensitive facts are marked.

import { NEGATIONS, words, stem } from "@piomio/shared";

export { words, stem, stems, overlap, containment } from "@piomio/shared";

/** Does the text deny something ("does not", "без", "никогда")? Claims that differ in this are not the same claim. */
export function negated(text: string): boolean {
  return words(text.replace(/n't\b/gi, " not")).some((w) => NEGATIONS.has(w));
}

/** " word word … " for word-prefix matching: haystack.includes(" " + stem). */
export function haystack(text: string): string {
  return ` ${words(text).join(" ")} `;
}

/** A short title from a fact's text: its first sentence, cut at a word. */
export function headline(text: string, max = 80): string {
  const flat = String(text ?? "").replace(/\s+/g, " ").trim();
  const first = /^(.+?[.!?])(\s|$)/.exec(flat)?.[1] ?? flat;
  const s = first.replace(/[.!?]+$/, "");
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1);
  const at = cut.lastIndexOf(" ");
  return `${at > max / 2 ? cut.slice(0, at) : cut}…`;
}

/** The same subject ("Анна" / "Анну", "Perm" / "perm"). */
export function sameEntity(a: string, b: string): boolean {
  const x = words(a).map(stem).join(" ");
  const y = words(b).map(stem).join(" ");
  return !!x && x === y;
}

// ---------- guards ----------

const SECRET_PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(?:sk|pk|rk)[-_](?:live|test|proj|ant)?[-_]?[A-Za-z0-9_-]{16,}/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{30,}/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/,
  /\b\d{9,10}:[A-Za-z0-9_-]{30,}\b/, // bot tokens
  /(?:password|passwd|passcode|пароль|пин-?код|pin code|secret|token|api key|апи ключ|ключ api)(?:\s+[^\s:=]+){0,3}?\s*(?:\bis\b|:|=|—|-)\s*\S{4,}/i,
  /(?:cvv|cvc)\s*:?\s*\d{3,4}\b/i,
  /(?:seed phrase|мнемоническ\S* фраз\S*|сид-?фраз\S*)/i,
];

function luhn(digits: string): boolean {
  let sum = 0;
  let dbl = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (dbl) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

/** Long random-looking tokens: letters and digits mixed, 32+ characters. */
function highEntropy(text: string): boolean {
  for (const m of text.matchAll(/[A-Za-z0-9+/_=-]{32,}/g)) {
    const s = m[0];
    if (/^vault:/.test(s)) continue;
    if (/[a-z]/.test(s) && /[A-Z]/.test(s) && /\d/.test(s)) return true;
    if (/^[a-f0-9]{40,}$/i.test(s)) return true;
  }
  return false;
}

/** Why a text must not be remembered (a secret), or undefined. vault:// references are fine. */
export function secretReason(text: string): string | undefined {
  const t = String(text ?? "").replace(/vault:\/\/[\w.-]+/g, "");
  for (const p of SECRET_PATTERNS) if (p.test(t)) return "secret";
  for (const m of t.matchAll(/\b(?:\d[ -]?){13,19}\b/g)) {
    const digits = m[0].replace(/\D/g, "");
    if (digits.length >= 13 && digits.length <= 19 && luhn(digits)) return "card";
  }
  if (highEntropy(t)) return "token";
  return undefined;
}

const SENSITIVE = [
  // health
  /\b(diagnos\w*|illness|disease|allerg\w*|cancer|hiv|diabetes|depress\w*|anxiety|therap\w*|psychiatr\w*|medication|prescri\w*|pregnan\w*|disorder|surgery)\b/i,
  /(диагноз|болезн|болеет|аллерги|(?<!\p{L})рак(?:а|ом|у)?(?!\p{L})|(?<!\p{L})вич(?!\p{L})|диабет|депресс|терапевт|психиатр|психотерап|лекарств|беремен|расстройств|операци(?:я|и|ю|ей)(?!\p{L}))/iu,
  // money
  /\b(salary|income|debt|loan|mortgage|bank account|credit score|bankrupt\w*)\b/i,
  /(зарплат|(?<!\p{L})доход|(?<!\p{L})долг(?:и|а|ов|ом|ам)?(?!\p{L})|кредит|ипотек|банковск\S* сч|банкрот)/iu,
  // beliefs, intimate life, legal
  /\b(religio\w*|political views|votes? for|sexual\w*|gay|lesbian|bisexual|transgender|criminal record|arrest\w*|lawsuit)\b/i,
  /(религи|политическ\S* взгляд|голосует за|сексуальн|ориентаци|судимост|(?<!\p{L})арест|судебн)/iu,
  // documents
  /\b(passport|ssn|social security|driver'?s licen[cs]e number|tax id)\b/i,
  /(паспорт|снилс|(?<!\p{L})инн(?!\p{L})|номер прав)/iu,
];

/** Health, money, beliefs, intimate life, legal matters, documents: remembered only with the user's yes. */
export function looksSensitive(text: string): boolean {
  return SENSITIVE.some((p) => p.test(String(text ?? "")));
}
