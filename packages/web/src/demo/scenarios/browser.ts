// The browser and teach mode: the person shows Bit how they add a DNS record in a registrar's panel that has no API
// (pointer, voice, a Highlight on the saved row). Bit retells it and asks what may be done without asking, the skill is
// saved with that one pre-approved click, then Bit does the other thirteen domains and stops at the one that looks
// different. The steps were the same every time, so Bit writes them down as a script and runs it every Monday; on
// Monday the panel has been redesigned, the script stops, and Bit finishes by hand and fixes the script.

import browserEn from "../../../../../plugins/browser/.piomio-plugin/locales/en.json";
import browserRu from "../../../../../plugins/browser/.piomio-plugin/locales/ru.json";
import { t as ui } from "../../i18n";
import { BrowserSim, type PanelPage } from "../director/browser";
import { addLabelsOf, domainOf, domainsOf, newDomainOf } from "../assets/registrar/registrar.mjs";
import type { Chapter } from "./types";

const PLUGIN_TEXT: Record<string, Record<string, string>> = { en: browserEn, ru: browserRu };

export const browser: Chapter = {
  id: "browser",
  agent: "bit",
  async play({ d, h, c, clock }) {
    const t = c.chapters.browser;
    const say = (key: string) => PLUGIN_TEXT[c.locale]?.[key] ?? PLUGIN_TEXT.en[key];
    const site = domainOf(c.locale);
    const domains = domainsOf(c.locale);
    const fresh = newDomainOf(c.locale);
    const [oldButton, newButton] = addLabelsOf(c.locale);
    const sim = new BrowserSim(h.hub, clock, c.locale);
    const minimize = () => d.pressIfThere(() => document.querySelector(`button[aria-label="${ui("liveView.minimize")}"]`), "the live view's minimize button");
    try {
      await sim.load();
      await d.open("bit");
      await d.wait(500);
      await d.say(t.ask);

      const start = h.reply("bit");
      await start.think(500);
      await start.tool("browser_teach", { goal: t.goal }, "the person is showing", 400, "tool", "browser_teach");
      await start.write(t.watching);
      start.done();
      // The live view opens large, with the teach bar: control is the person's.
      sim.startTeach("bit", t.goal);
      await sim.show("domains");
      await d.wait(1400);

      const click = async (part: string, next: PanelPage) => {
        await d.pointAt(sim.where(part), part);
        await sim.show(next);
        sim.step();
        await d.wait(700);
      };
      await click("domain-0", "zone");
      await d.speak(t.voice[0]);
      await click("add", "form");
      await d.pointAt(sim.where("value"), "the value field");
      await sim.show("form2");
      sim.step();
      await d.speak(t.voice[1]);
      await click("save", "saved");
      await d.wait(300);
      const row = sim.where("newrow");
      if (row) await d.highlight(row.box);
      await d.speak(t.voice[2]);

      const done = sim.next("teach:done");
      await d.pressText(say("ui.teach.done"));
      await done;
      sim.endTeach();
      await d.wait(500);
      await d.pressIfThere(() => document.querySelector(`button[aria-label="${ui("liveView.collapse")}"]`), "the live view's collapse button");
      await d.wait(500);
      await minimize();
      await d.wait(500);

      const learn = h.reply("bit");
      await learn.think(900);
      await learn.write(t.retell);
      learn.push({ type: "choices", options: [...t.choices] });
      learn.done();
      await d.wait(1600);
      await d.choose(t.choices[0]);

      const save = h.reply("bit");
      await save.think(500);
      const ap = await save.approval({
        tool: "hub_skill_save",
        input: { name: t.goal, allow: [{ site, label: "save", only: "TXT" }] },
        summary: t.skillSummary,
        effect: "local-write",
      });
      await d.decide(ap.id, "approve", 1700);
      await save.write(t.saved);
      save.done();
      await d.wait(1200);

      // The other thirteen, by the skill. One already has a record of its own: Bit leaves it and asks.
      await d.say(t.restAsk);
      const run = h.reply("bit");
      await run.think(400);
      await run.write(t.restStart);
      sim.drive("bit", "browser_open");
      await sim.show("domains");
      for (const [i, name] of domains.slice(1).entries()) {
        sim.drive("bit", "browser_submit");
        await run.tool("browser_submit", { site, domain: name, record: "TXT _dmarc" }, i === 0 ? "skipped: _dmarc is there already (p=none)" : "saved, in the list", 280, "web", name);
      }
      sim.drive(null, null);
      await d.wait(600);
      await minimize();
      await run.write(`\n\n${t.restDone}`);
      run.push({ type: "choices", options: [...t.oddChoices] });
      run.done();
      await d.wait(1600);
      await d.choose(t.oddChoices[0]);

      const odd = h.reply("bit");
      await odd.think(400);
      await odd.tool("browser_submit", { site, domain: domains[1], record: "TXT _dmarc" }, "saved, in the list", 600, "web", domains[1]);
      await odd.write(t.oddDone);
      odd.done();
      await d.wait(1000);

      // The same steps every time: Bit writes them down as the skill's script.
      const script = h.reply("bit");
      await script.think(700);
      await script.tool("skill_script_save", { name: t.goal }, "saved", 700, "tool", "skill_script_save");
      await script.write(t.scriptNote);
      script.done();
      await d.wait(2800);

      await d.say(t.scheduleAsk);
      const sched = h.reply("bit");
      await sched.think(400);
      await sched.tool("trigger_create", { kind: "schedule", cron: "0 9 * * 1", skill: t.goal }, "created", 600, "tool", "trigger_create");
      await sched.write(t.scheduled);
      sched.done();
      await d.wait(1800);

      // Monday: a 15th domain, and the panel was redesigned. The script stops; Bit finishes by hand and fixes it.
      const monday = h.reply("bit");
      await monday.think(500);
      sim.drive("bit", "skill_run");
      await sim.show("zone2");
      await monday.tool("skill_run", { name: t.goal, input: { domain: fresh } }, `14 already there. Stopped at step 3 on ${fresh}: no button «${oldButton}»`, 1100, "tool", "skill_run");
      sim.drive("bit", "browser_click");
      await monday.tool("browser_click", { site, target: newButton }, "ok", 700, "web", site);
      await sim.show("form3");
      sim.drive("bit", "browser_submit");
      await monday.tool("browser_submit", { site, domain: fresh, record: "TXT _dmarc" }, "saved, in the list", 800, "web", site);
      await sim.show("saved2");
      await d.wait(900);
      sim.drive(null, null);
      await monday.tool("skill_script_save", { name: t.goal }, "saved; the old version kept", 600, "tool", "skill_script_save");
      await minimize();
      await monday.write(t.monday);
      monday.done();
      await d.wait(2600);
    } finally {
      sim.dispose();
    }
  },
};
