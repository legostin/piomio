// The pages for one kind of reader each keep to what exists: every docs section a block points at is a heading of that
// docs page in every language the docs are written in, every flow it names is a flow, every word a page uses is in the
// catalogs and none written for it is left unused, and each page ends with what the product does not do.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { anchors, parseDoc } from "./docs/markdown";
import { AUDIENCE_DOCS, AUDIENCE_IDS, AUDIENCES, type Part } from "./audiences";
import { DOCS, FLOW_IDS, type DocRef } from "./flows";
import { PAGES, isAudience, pagePath } from "./pages";
import en from "./locales/en.json";

const GUIDE = resolve(import.meta.dirname, "../../../docs/guide");
const headings = (lang: string, slug: string) => anchors(parseDoc(readFileSync(resolve(GUIDE, lang, `${slug}.md`), "utf8")).blocks);
const src = (file: string) => readFileSync(resolve(import.meta.dirname, file), "utf8");

/** The catalog keys a part shows. */
function partKeys(p: Part): string[] {
  switch (p.kind) {
    case "ask":
      return [p.text];
    case "timeline":
      return p.steps.flatMap((s) => [s.text, ...(s.day ? [s.day] : []), ...(s.presses ?? [])]);
    case "points":
      return p.cards.flatMap((c) => [c.title, ...c.items]);
    case "table":
      return [p.corner, ...p.cols, ...p.rows.flatMap((r) => [r.head, ...r.cells])];
    case "command":
      return [p.note];
    case "figure":
      return [];
  }
}

describe("the audience pages", () => {
  it("are pages of the site, at /for/<audience>/", () => {
    expect(AUDIENCES.map((a) => a.id)).toEqual([...AUDIENCE_IDS]);
    for (const id of AUDIENCE_IDS) {
      expect(PAGES, id).toContain(id);
      expect(isAudience(id)).toBe(true);
      expect(pagePath(id)).toBe(`for/${id}/`);
    }
    expect(isAudience("flows")).toBe(false);
    expect(pagePath("flows")).toBe("flows/");
  });

  it("point at docs sections that exist in English and Russian", () => {
    for (const [key, d] of Object.entries(AUDIENCE_DOCS)) {
      expect(headings("en", d.slug), `${key}: en/${d.slug}.md`).toContain(d.anchor.en);
      expect(headings("ru", d.slug), `${key}: ru/${d.slug}.md`).toContain(d.anchor.ru);
      expect(en, key).toHaveProperty(d.label);
    }
  });

  it("use every docs section they add, name only real flows, and repeat neither in a block", () => {
    const known = new Set<DocRef>([...Object.values(AUDIENCE_DOCS), ...Object.values(DOCS)]);
    const used = new Set<DocRef>();
    for (const a of AUDIENCES)
      for (const b of a.blocks) {
        const at = `${a.id}/${b.id}`;
        expect(b.docs.length, at).toBeGreaterThan(0);
        expect(new Set(b.docs).size, at).toBe(b.docs.length);
        for (const d of b.docs) {
          expect(known.has(d), `${at}: ${d.slug}#${d.anchor.en}`).toBe(true);
          used.add(d);
        }
        for (const f of b.flows ?? []) expect(FLOW_IDS, at).toContain(f);
        expect(new Set(b.flows).size, at).toBe(b.flows?.length ?? 0);
      }
    expect(Object.entries(AUDIENCE_DOCS).filter(([, d]) => !used.has(d)).map(([k]) => k)).toEqual([]);
  });

  it("have their words in the catalog, and leave none unused", () => {
    const shown = new Set<string>();
    for (const a of AUDIENCES) {
      const own = ["meta.title", "meta.description", "name", "nav", "card", "title", "lead", "end"].map((k) => `for.${a.id}.${k}`);
      const keys = [...own, ...a.ledger.map(([, label]) => label), ...a.blocks.flatMap((b) => [`for.${a.id}.${b.id}.title`, `for.${a.id}.${b.id}.lead`, ...b.parts.flatMap(partKeys)])];
      for (const k of keys) {
        expect(en, `${a.id}: ${k}`).toHaveProperty(k);
        shown.add(k);
      }
      expect(Object.keys(en).filter((k) => k.startsWith(`for.${a.id}.`) && !keys.includes(k)), a.id).toEqual([]);
    }
    // The rest of the block: the docs links' words, and what the components name themselves.
    for (const d of Object.values(AUDIENCE_DOCS)) shown.add(d.label);
    const code = ["sections/Audiences.tsx", "sections/Sections.tsx", "components/AudienceFigures.tsx"].map(src).join("\n");
    const rest = Object.keys(en).filter((k) => k.startsWith("for.") && !shown.has(k));
    expect(rest.filter((k) => !code.includes(`"${k}"`))).toEqual([]);
  });

  it("lead with numbers, have four to six blocks, and end with what they do not do", () => {
    for (const a of AUDIENCES) {
      expect(a.ledger.length, a.id).toBe(3);
      expect(a.blocks.length, a.id).toBeGreaterThanOrEqual(4);
      expect(a.blocks.length, a.id).toBeLessThanOrEqual(6);
      expect(new Set(a.blocks.map((b) => b.id)).size, a.id).toBe(a.blocks.length);
      const last = a.blocks[a.blocks.length - 1];
      expect(last.id, a.id).toBe("limits");
      const cards = last.parts.flatMap((p) => (p.kind === "points" ? p.cards.map((c) => c.title) : []));
      expect(cards, a.id).toEqual(["for.not", "for.still"]);
      // A worked example begins with the person, and within a day its clock never goes back.
      for (const b of a.blocks)
        for (const p of b.parts) {
          if (p.kind !== "timeline") continue;
          expect(p.steps[0].who, `${a.id}/${b.id}`).toBe("person");
          let last = "";
          let day: string | undefined;
          for (const s of p.steps) {
            if (s.day !== day) last = "";
            day = s.day;
            if (!s.time) continue;
            // The night of the server's day goes over midnight.
            if (!(a.id === "self-hosted" && s.time < "12:00" && last > "12:00")) expect(s.time >= last, `${a.id}/${b.id} ${s.time} after ${last}`).toBe(true);
            last = s.time;
          }
        }
    }
  });
});
