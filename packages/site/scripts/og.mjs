// Open Graph pictures (1200×630, one per language), drawn from a small HTML card in the site's style with Playwright.

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const FONTS = resolve(import.meta.dirname, "../../web/src/assets/fonts");
const CJK = resolve(import.meta.dirname, "../src/assets/fonts");

function card(t) {
  const font = (name) => pathToFileURL(join(FONTS, name)).href;
  const cjk = (name) => pathToFileURL(join(CJK, name)).href;
  return `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face { font-family: Geist; src: url(${font("geist-latin-wght-normal.woff2")}); unicode-range: U+0000-00FF, U+2000-206F; font-weight: 100 900; }
@font-face { font-family: Geist; src: url(${font("geist-cyrillic-wght-normal.woff2")}); unicode-range: U+0400-045F; font-weight: 100 900; }
@font-face { font-family: "Noto Sans SC"; src: url(${cjk("noto-sans-sc-400.woff2")}); font-weight: 400; font-display: swap; }
@font-face { font-family: "Noto Sans SC"; src: url(${cjk("noto-sans-sc-700.woff2")}); font-weight: 700; font-display: swap; }
* { box-sizing: border-box; }
body { margin: 0; width: 1200px; height: 630px; background: #ffffff; color: #18181b; font-family: Geist, "Noto Sans SC", "WenQuanYi Micro Hei", sans-serif; overflow: hidden; position: relative; -webkit-font-smoothing: antialiased; }
.left { position: absolute; left: 72px; top: 72px; width: 600px; }
.brand { display: flex; align-items: center; gap: 14px; font-size: 30px; font-weight: 600; letter-spacing: -0.02em; }
h1 { font-size: 66px; line-height: 1.04; font-weight: 600; letter-spacing: -0.035em; margin: 56px 0 0; }
/* The second half of the headline steps back to grey, as on the page. */
mark { background: none; color: #71717a; }
p { font-size: 24px; line-height: 1.45; color: #52525b; margin: 28px 0 0; width: 540px; }
.win { position: absolute; right: 56px; top: 124px; width: 440px; height: 382px; border-radius: 14px; background: #f4f4f5; box-shadow: 0 0 0 1px rgba(0,0,0,.08), 0 16px 40px -16px rgba(0,0,0,.16); overflow: hidden; }
.bar { height: 36px; display: flex; gap: 8px; align-items: center; padding: 0 16px; border-bottom: 1px solid rgba(0,0,0,.08); }
.bar i { width: 11px; height: 11px; border-radius: 50%; display: block; background: #d4d4d8; }
.sheet { position: absolute; inset: 37px 0 0 0; background: #ffffff; padding: 22px; display: flex; flex-direction: column; gap: 16px; }
.u { align-self: flex-end; background: #f0f0f2; border-radius: 14px; padding: 11px 15px; font-size: 18px; }
.a { display: flex; gap: 12px; }
/* An agent's face as the app draws it: a flat circle and two white capsule eyes. */
.av { width: 32px; height: 32px; border-radius: 50%; background: #d6409f; flex: none; position: relative; }
.av::before, .av::after { content: ""; position: absolute; top: 12px; width: 4px; height: 7px; border-radius: 2px; background: #fff; }
.av::before { left: 9.5px; } .av::after { right: 9.5px; }
.b { padding-top: 4px; font-size: 16.5px; line-height: 1.45; }
.card { margin-left: 44px; background: #fff; border: 1px solid #e4e4e7; border-radius: 10px; padding: 14px 16px; font-size: 15px; font-weight: 500; }
.btn { display: inline-block; margin-top: 12px; padding: 7px 14px; border-radius: 8px; background: #18181b; color: #fff; font-size: 14px; font-weight: 500; }
</style></head><body>
<div class="left">
  <div class="brand">${readFileSync(resolve(import.meta.dirname, "../public/favicon.svg"), "utf8").replace("<svg ", '<svg width="48" height="48" ')} Piomio</div>
  <h1>${t.lead} <mark>${t.marker}</mark></h1>
  <p>${t.sub}</p>
</div>
<div class="win">
  <div class="bar"><i></i><i></i><i></i></div>
  <div class="sheet">
    <div class="u">${t.ask}</div>
    <div class="a"><div class="av"></div><div class="b">${t.answer}</div></div>
    <div class="card">${t.card}<br><span class="btn">${t.approve}</span></div>
  </div>
</div>
</body></html>`;
}

const TEXT = {
  en: {
    lead: "Your own AI team",
    marker: "on your computer",
    sub: "Free and open source. It uses the Claude Code or Codex plan you already have, and asks before anything leaves.",
    ask: "Go through my mail",
    answer: "Done: 47 emails. Three matter, a reply to Anna is drafted.",
    card: "Send an email to anna@studio-north.example",
    approve: "Allow",
  },
  ru: {
    lead: "Своя команда ИИ-агентов",
    marker: "на твоём компьютере",
    sub: "Бесплатно и с открытым кодом. Думает на твоей подписке Claude Code или Codex и спрашивает, прежде чем что-то отправить.",
    ask: "Разбери почту",
    answer: "Готово: 47 писем. Важного три, ответ Анне готов.",
    card: "Отправить письмо anna@sever-studio.example",
    approve: "Разрешить",
  },
  zh: {
    lead: "你自己的 AI 团队",
    marker: "就在你的电脑上",
    sub: "免费、开源。用你已有的 Claude Code 或 Codex 订阅，对外发出任何东西之前都会先问你。",
    ask: "整理我的邮件",
    answer: "好了：47 封邮件。重要的有三封，给 Anna 的回复已经起草。",
    card: "发送邮件到 anna@studio-north.example",
    approve: "允许",
  },
};

/** Writes og-<lang>.png into `dist`; without a browser it says so and leaves them out. */
export async function ogImages(dist, languages) {
  let chromium;
  try {
    ({ chromium } = await import("playwright"));
  } catch {
    console.warn("[site] no playwright: Open Graph pictures skipped");
    return;
  }
  let browser;
  try {
    browser = await chromium.launch();
  } catch (e) {
    console.warn(`[site] no browser for Open Graph pictures (npx playwright install chromium): ${e.message.split("\n")[0]}`);
    return;
  }
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
    for (const lang of languages) {
      await page.setContent(card(TEXT[lang] ?? TEXT.en), { waitUntil: "load" });
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: join(dist, `og-${lang}.png`), type: "png" });
    }
  } finally {
    await browser.close();
  }
}
