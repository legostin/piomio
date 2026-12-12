// The worked examples keep to what exists: every docs section a flow points at is a heading of that docs page in every
// language the docs are written in, every word a flow uses is in the catalogs, and the clock of a flow runs forward.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { anchors, parseDoc } from "./docs/markdown";
import { DOCS, FLOW_IDS, FLOWS, type DocKey } from "./flows";
import en from "./locales/en.json";

const GUIDE = resolve(import.meta.dirname, "../../../docs/guide");
const headings = (lang: string, slug: string) => anchors(parseDoc(readFileSync(resolve(GUIDE, lang, `${slug}.md`), "utf8")).blocks);

describe("the worked examples", () => {
  it("point at docs sections that exist in English and Russian", () => {
    for (const [key, d] of Object.entries(DOCS)) {
      expect(headings("en", d.slug), `${key}: en/${d.slug}.md`).toContain(d.anchor.en);
      expect(headings("ru", d.slug), `${key}: ru/${d.slug}.md`).toContain(d.anchor.ru);
      expect(en, key).toHaveProperty(d.label);
    }
  });

  it("use every docs section they list, and list no flow twice", () => {
    expect(FLOWS.map((f) => f.id)).toEqual([...FLOW_IDS]);
    const used = new Set<DocKey>(FLOWS.flatMap((f) => f.docs));
    expect([...used].sort()).toEqual(Object.keys(DOCS).sort());
    for (const f of FLOWS) expect(new Set(f.docs).size, f.id).toBe(f.docs.length);
  });

  it("have their words in the catalog", () => {
    for (const f of FLOWS) {
      for (const part of ["title", "card", "short", "gain", "lead", "ask", "math", "limit"]) expect(en, f.id).toHaveProperty(`flows.${f.id}.${part}`);
      const keys = [...f.steps.flatMap((s) => [s.text, ...(s.day ? [s.day] : []), ...(s.presses ?? [])]), ...f.ledger.map(([, label]) => label), ...f.stops, ...f.gets, ...f.rows.flat()];
      for (const k of keys) expect(en, `${f.id}: ${k}`).toHaveProperty(k);
      // Nothing written for a flow is left unused.
      const own = Object.keys(en).filter((k) => k.startsWith(`flows.${f.id}.`) && !/\.(title|card|short|gain|lead|ask|math|limit)$/.test(k));
      expect(own.filter((k) => !(keys as string[]).includes(k)), f.id).toEqual([]);
    }
  });

  it("begin with the person, and keep the clock of a day in order", () => {
    for (const f of FLOWS) {
      expect(f.steps[0].who, f.id).toBe("person");
      expect(f.ledger.length, f.id).toBe(3);
      expect(f.rows.length, f.id).toBe(3);
      // Within one day (the same day label, or none) the times never go back, except over midnight in the night flow.
      let last = "";
      let day: string | undefined;
      for (const s of f.steps) {
        const label = s.day ? `${s.day}${JSON.stringify(s.dayParams ?? {})}` : undefined;
        if (label !== day) last = "";
        day = label;
        if (!s.time) continue;
        if (f.id !== "overnight") expect(s.time >= last, `${f.id} ${s.time} after ${last}`).toBe(true);
        last = s.time;
      }
    }
  });
});
