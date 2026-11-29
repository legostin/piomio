// What a link's card shows (LinkPreview): the page's own title, description, site name, picture and icon, read from
// its <head> (Open Graph, Twitter cards, <title>, <link rel=icon>). The page is fetched by MediaService.link only for
// addresses the hub decided may go out (policy/pictures.ts); nothing here goes out.

import type { LinkPreview } from "@piomio/shared";

const MAX_TITLE = 300;
const MAX_DESCRIPTION = 500;
const MAX_SITE = 100;
/** How much of the page is looked at: a head is rarely longer. */
const MAX_SCAN = 512 * 1024;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", laquo: "«", raquo: "»", mdash: "—", ndash: "–", hellip: "…" };

function entities(s: string): string {
  return s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (m, e: string) => {
    if (e[0] !== "#") return ENTITIES[e.toLowerCase()] ?? m;
    const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
  });
}

const clean = (s: string | undefined, max: number): string | undefined => {
  const v = entities(s ?? "").replace(/\s+/g, " ").trim();
  return v ? (v.length > max ? `${v.slice(0, max - 1).trimEnd()}…` : v) : undefined;
};

/** A tag longer than this is not one a head needs (and is skipped). */
const MAX_TAG = 16 * 1024;

/**
 * The `<name …>` tags of a page, in order, in linear time: the page is the site's, so nothing here may rescan what
 * follows a tag (`<meta <meta <meta…` without a ">" would make a regex like /<meta[^>]*>/ quadratic).
 */
function tags(html: string, name: string): string[] {
  const out: string[] = [];
  const open = new RegExp(`<${name}(?![\\w-])`, "gi");
  let gt = -1;
  for (let m = open.exec(html); m; m = open.exec(html)) {
    if (gt < m.index) gt = html.indexOf(">", m.index);
    if (gt < 0) break;
    if (gt - m.index <= MAX_TAG) out.push(html.slice(m.index, gt + 1));
    open.lastIndex = gt + 1;
  }
  return out;
}

/** The attributes of one tag (`<meta property="og:title" content="…">`), names lowercased; the first one wins. */
function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  // Every name matches at its first character and the value is optional, so no part of the tag is read twice.
  for (const m of tag.slice(1).matchAll(/([^\s"'<>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
    const v = m[2] ?? m[3] ?? m[4];
    const k = m[1].toLowerCase();
    if (v !== undefined && !(k in out)) out[k] = v;
  }
  return out;
}

/** The charset a page names: its Content-Type, else a <meta charset> near the top. */
export function pageCharset(type: string, head: Buffer): string {
  const fromType = /charset\s*=\s*["']?([\w.:-]+)/i.exec(type)?.[1];
  if (fromType) return fromType.toLowerCase();
  const top = head.subarray(0, 4096).toString("latin1");
  for (const tag of tags(top, "meta")) {
    const meta = /charset\s*=\s*["']?([\w.:-]+)/i.exec(tag)?.[1];
    if (meta) return meta.toLowerCase();
  }
  return "utf-8";
}

/** The page as text, in its own charset (windows-1251 still lives on); utf-8 when the name is unknown. */
export function decodePage(data: Buffer, type: string): string {
  const body = data.subarray(0, MAX_SCAN);
  try {
    return new TextDecoder(pageCharset(type, body)).decode(body);
  } catch {
    return new TextDecoder("utf-8").decode(body);
  }
}

/** An http(s) address the page names, made absolute against where it was fetched from. */
function absolute(raw: string | undefined, base: URL): string | undefined {
  if (!raw?.trim()) return undefined;
  try {
    const u = new URL(entities(raw.trim()), base);
    return (u.protocol === "https:" || u.protocol === "http:") && u.hostname && !u.username && !u.password && u.href.length <= 2048 ? u.href : undefined;
  } catch {
    return undefined;
  }
}

/** The text of the first <title>: one search for its end, so many "<title>" without one cost no more. */
function titleOf(head: string): string | undefined {
  const open = /<title(?![\w-])/i.exec(head);
  if (!open) return undefined;
  const start = head.indexOf(">", open.index);
  if (start < 0) return undefined;
  const close = /<\/title\s*>/gi;
  close.lastIndex = start + 1;
  const end = close.exec(head);
  return end ? head.slice(start + 1, end.index) : undefined;
}

/** The card of a page fetched from `url` (after redirects: `base`). */
export function parseLinkPreview(html: string, url: URL, base: URL = url): LinkPreview {
  const end = html.search(/<\/head\s*>|<body[\s>]/i);
  const head = end > 0 ? html.slice(0, end) : html;
  const meta = new Map<string, string>();
  for (const tag of tags(head, "meta")) {
    const a = attrs(tag);
    const key = (a.property ?? a.name ?? a.itemprop ?? "").toLowerCase();
    if (key && a.content !== undefined && !meta.has(key)) meta.set(key, a.content);
  }
  let icon: string | undefined;
  let touch: string | undefined;
  for (const tag of tags(head, "link")) {
    const a = attrs(tag);
    const rel = (a.rel ?? "").toLowerCase().split(/\s+/);
    if (rel.includes("mask-icon")) continue;
    if (rel.includes("icon") && !icon) icon = absolute(a.href, base);
    else if (rel.some((r) => r.startsWith("apple-touch-icon")) && !touch) touch = absolute(a.href, base);
  }
  const first = (...keys: string[]) => keys.map((k) => meta.get(k)).find((v) => v?.trim());
  const title = clean(first("og:title", "twitter:title") ?? titleOf(head), MAX_TITLE);
  return {
    url: url.href,
    host: url.hostname.replace(/^www\./, ""),
    title,
    description: clean(first("og:description", "twitter:description", "description"), MAX_DESCRIPTION),
    site: clean(first("og:site_name", "application-name"), MAX_SITE),
    image: absolute(first("og:image", "og:image:url", "og:image:secure_url", "twitter:image", "twitter:image:src"), base),
    icon: icon ?? touch ?? absolute("/favicon.ico", base),
  };
}
