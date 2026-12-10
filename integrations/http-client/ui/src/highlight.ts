// Bodies in colour, without a library: one forward scan that never parses, so a body that is not valid JSON yet (a
// {{variable}} where a value goes, a line half typed) is coloured as far as it reads. The result is escaped HTML: no
// character of a body ever becomes markup.

/** Larger bodies are shown plain: colouring them would slow the page for little. */
export const HIGHLIGHT_MAX = 200 * 1024;

/** A {{variable}} or a vault reference: filled in when the request leaves. */
const MARK = /\{\{\s*[\w.-]+\s*\}\}|vault:\/\/[A-Za-z0-9][\w.-]*(?:#[\w.-]+)?/g;
const VAR_AT = /\{\{\s*[\w.-]+\s*\}\}/y;
const NUMBER_AT = /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const LITERAL_AT = /(?:true|false|null)\b/y;
const SPACE_AT = /\s+/y;
const WORD_AT = /[^"{}[\],:\s]+/y;

const ENTITY: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ENTITY[c]);
const span = (kind: string, html: string): string => `<span class="hc-j-${kind}">${html}</span>`;

/** Escaped text with its {{variables}} and vault references marked. */
export function highlightPlain(text: string): string {
  let out = "";
  let last = 0;
  for (const m of text.matchAll(MARK)) {
    out += esc(text.slice(last, m.index)) + span("var", esc(m[0]));
    last = m.index + m[0].length;
  }
  return out + esc(text.slice(last));
}

/** What `re` (sticky) matches at `i`, if anything. */
function at(re: RegExp, text: string, i: number): string | undefined {
  re.lastIndex = i;
  return re.exec(text)?.[0];
}

/**
 * JSON as escaped HTML: keys, strings, numbers, true/false/null and punctuation in spans of their own. `marks`: also
 * mark {{variables}} and vault references (a request; a response holds none of ours).
 */
export function highlightJson(text: string, marks = true): string {
  let out = "";
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    if (c === '"') {
      // A string ends at its closing quote, or at the end of its line when it has none (JSON has no raw newlines).
      let j = i + 1;
      while (j < n && text[j] !== '"' && text[j] !== "\n") j += text[j] === "\\" ? 2 : 1;
      if (j < n && text[j] === '"') j++;
      j = Math.min(j, n);
      let k = j;
      while (k < n && (text[k] === " " || text[k] === "\t" || text[k] === "\r" || text[k] === "\n")) k++;
      const s = text.slice(i, j);
      out += span(text[k] === ":" ? "key" : "str", marks ? highlightPlain(s) : esc(s));
      i = j;
      continue;
    }
    if ("{}[],:".includes(c)) {
      const v = marks && c === "{" ? at(VAR_AT, text, i) : undefined;
      out += v ? span("var", esc(v)) : span("punct", c);
      i += v ? v.length : 1;
      continue;
    }
    const space = at(SPACE_AT, text, i);
    if (space) {
      out += space;
      i += space.length;
      continue;
    }
    const num = at(NUMBER_AT, text, i);
    if (num) {
      out += span("num", num);
      i += num.length;
      continue;
    }
    const lit = at(LITERAL_AT, text, i);
    if (lit) {
      out += span("lit", lit);
      i += lit.length;
      continue;
    }
    const word = at(WORD_AT, text, i) ?? c;
    out += esc(word);
    i += word.length;
  }
  return out;
}

/** A body is JSON by its type, or by how it starts. */
export const isJson = (text: string, contentType: string): boolean => /json/i.test(contentType) || /^\s*[[{]/.test(text);
