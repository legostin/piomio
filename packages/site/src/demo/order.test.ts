import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { FLOW_IDS } from "../flows";
import en from "../locales/en.json";
import ru from "../locales/ru.json";
import { FLOW_CHAPTERS, FLOW_STORIES, SHOWN, WORK } from "./order";
import { CHAPTERS } from "./protocol";

const DEMO_CONTENT = resolve(import.meta.dirname, "../../../web/src/demo/content");

describe("the order the page shows the demo in", () => {
  it("gives every chapter of the demo one place: the row of chips, or next to its flow", () => {
    const flowsOnly = FLOW_STORIES.filter((id) => !SHOWN.includes(id));
    expect([...SHOWN, ...flowsOnly].sort()).toEqual([...CHAPTERS].sort());
    expect(new Set(SHOWN).size).toBe(SHOWN.length);
  });

  it("opens on the project task and keeps the row short", () => {
    expect(SHOWN[0]).toBe("project");
    expect(WORK).toContain("project");
    expect(SHOWN.length).toBeLessThanOrEqual(15);
  });
});

describe("the flows the demo plays", () => {
  it("are flows of the page, each with a chapter of its own and its words", () => {
    const ids = Object.keys(FLOW_CHAPTERS);
    for (const id of ids) expect(FLOW_IDS, id).toContain(id);
    expect(new Set(FLOW_STORIES).size).toBe(ids.length);
    for (const f of Object.values(FLOW_CHAPTERS)) {
      expect(CHAPTERS, f.chapter).toContain(f.chapter);
      if (f.note) expect(en, f.note).toHaveProperty(f.note);
    }
    // No line about a flow's demo is left without its flow.
    const notes = Object.values(FLOW_CHAPTERS).flatMap((f) => (f.note ? [f.note] : []));
    const own = Object.keys(en).filter((k) => k.startsWith("flows.play.") && !["watch", "note", "close"].includes(k.slice("flows.play.".length)));
    expect(own.sort()).toEqual([...notes].sort());
  });

  it("start with the words the page says the person types", async () => {
    // The demo's own texts (packages/web), loaded by path so the site's types stay its own.
    type Typed = { ask?: string; asks?: string[] };
    const content = async (lang: string): Promise<Record<string, Typed>> => (await import(/* @vite-ignore */ `${DEMO_CONTENT}/${lang}.ts`))[lang].chapters;
    const typed = (c: Typed | undefined): string => c?.ask ?? (c?.asks ?? []).join("\n\n");
    for (const [lang, catalog] of Object.entries({ en, ru })) {
      const chapters = await content(lang);
      for (const [flow, f] of Object.entries(FLOW_CHAPTERS)) expect(typed(chapters[f.chapter]), `${lang} ${flow}`).toBe((catalog as Record<string, string>)[`flows.${flow}.ask`]);
    }
  });
});
