// The landing page keeps to its list of parts (pages.ts): the page shows them in that order, the grey band goes under
// every other one, every link to a part of it leads to one that exists, and the words written for the flow explorer and
// the mechanisms' switcher are all shown.

import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { FLOW_CHAPTERS } from "./demo/order";
import { CHAPTERS } from "./demo/protocol";
import { FLOWS } from "./flows";
import en from "./locales/en.json";
import ru from "./locales/ru.json";
import zh from "./locales/zh.json";
import { HOME_PARTS } from "./pages";

const src = (file: string) => readFileSync(resolve(import.meta.dirname, file), "utf8");
const SECTIONS = ["Stage", "FlowExplorer", "Audiences", "Features", "Work", "Sections"].map((f) => src(`sections/${f}.tsx`));

/** The opening tag of the section a component of the landing page renders. */
function sectionOf(component: string): string {
  for (const code of SECTIONS) {
    const at = code.indexOf(`export function ${component}(`);
    if (at < 0) continue;
    return /<[Ss]ection id="[^>]*>/.exec(code.slice(at))?.[0] ?? "";
  }
  return "";
}

describe("the landing page", () => {
  const home = /<>\s*([\s\S]*?)<\/>/.exec(src("App.tsx"))?.[1] ?? "";
  const tags = [...home.matchAll(/<(\w+) \/>/g)].map((m) => sectionOf(m[1]));

  it("shows its parts in the order of the list", () => {
    expect(tags.map((tag) => /id="([^"]+)"/.exec(tag)?.[1])).toEqual([...HOME_PARTS]);
  });

  it("lays the grey band under every other part, starting under the flows", () => {
    expect(tags.map((tag) => tag.includes('tone="canvas"'))).toEqual(HOME_PARTS.map((_, i) => i % 2 === 1));
  });

  it("is linked only at parts that exist", () => {
    // From any page: `${home}#part` and `…/#part`. Within the landing page itself: href="#part".
    const files = ["sections", "components"].flatMap((dir) => readdirSync(resolve(import.meta.dirname, dir)).map((f) => `${dir}/${f}`));
    const far = files.flatMap((f) => [...src(f).matchAll(/(?:\$\{home\}|\/)#([a-z][a-z-]*)[`"]/g)].map((m) => m[1]));
    const near = ["Stage", "FlowExplorer", "Features", "Work", "Sections"].flatMap((f) => [...src(`sections/${f}.tsx`).matchAll(/href="#([a-z][a-z-]*)"/g)].map((m) => m[1]));
    const anchors = [...far, ...near];
    expect(far).toContain("install");
    expect(near).toContain("install");
    for (const a of anchors) expect(HOME_PARTS as readonly string[], a).toContain(a);
  });
});

describe("the flow explorer", () => {
  const code = src("sections/FlowExplorer.tsx");

  it("says each flow in one line with the ledger's own numbers", () => {
    for (const f of FLOWS)
      for (const [lang, catalog] of Object.entries({ en, ru, zh })) {
        const line = (catalog as Record<string, string>)[`flows.${f.id}.gain`];
        const used = [...line.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
        expect(used.length, `${lang} ${f.id}`).toBeGreaterThanOrEqual(2);
        for (const p of used) expect(["a", "b", "c"], `${lang} ${f.id}`).toContain(p);
        // A number typed into the line would drift from the flow.
        expect(line.replace(/\{\w+\}/g, ""), `${lang} ${f.id}`).not.toMatch(/\d/);
      }
  });

  it("offers to play only the flows the demo has a chapter for, and says how many there are", () => {
    for (const f of Object.values(FLOW_CHAPTERS)) expect(CHAPTERS, f.chapter).toContain(f.chapter);
    expect(code).toContain("watchInDemo(demo.chapter, true)");
    expect(code).toContain('t("flows.home.lead", { n: Object.keys(FLOW_CHAPTERS).length })');
    for (const catalog of [en, ru, zh]) expect(catalog["flows.home.lead"]).toContain("{n}");
  });

  it("shows every word written for it", () => {
    const own = Object.keys(en).filter((k) => k.startsWith("flows.home."));
    expect(own.length).toBeGreaterThan(0);
    for (const k of own) expect(code, k).toContain(`"${k}"`);
  });
});

describe("the mechanisms", () => {
  it("are five blocks, each with its words", () => {
    const ids = [...(/BLOCK_IDS\s*=\s*\[([^\]]*)\]/.exec(src("sections/Features.tsx"))?.[1] ?? "").matchAll(/"([a-z]+)"/g)].map((m) => m[1]);
    expect(ids).toHaveLength(5);
    const parts = ["eyebrow", "title", "text", "p1", "p2", "p3"];
    for (const id of ids) for (const part of parts) expect(en, id).toHaveProperty(`feature.${id}.${part}`);
    expect(Object.keys(en).filter((k) => k.startsWith("feature.")).sort()).toEqual(ids.flatMap((id) => parts.map((part) => `feature.${id}.${part}`)).sort());
  });
});
