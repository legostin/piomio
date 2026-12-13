// The website's checks, on the built site (npm run build:site first): the landing page, the server guide, the worked
// examples, the pages for one kind of reader each and every docs page open without errors in every site language, the
// landing page has its parts in order with the flow explorer and the mechanisms' switcher working (and all of their
// panels in the prerendered page), a flow picked there plays in the first screen's window, the worked examples play
// their flow in the demo's window when asked (and load nothing of it before), and every chapter of
// the demo plays to its end in English and Russian (the app UI the demo shows), fast, without the demo hub meeting a
// request it does not know. Pass --lang to limit both. Simplified Chinese pages are checked; their embedded demo is
// still the English app.
//
//   node packages/site/scripts/check.mjs [--speed 8] [--only mail,send] [--lang ru]
//
// Exits 1 with a summary when something failed.

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { siteConfig } from "../site.config.ts";
import { HOME_PARTS, PAGES, pagePath } from "../src/pages.ts";
import { assertPublishedSeo, gaMeasurementId } from "../src/seo.ts";
import { docsCheckPlan } from "./docs-check.mjs";
import { builtBase, DIST, serve } from "./serve.mjs";

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const speed = Number(arg("speed", "8"));
// Chapters play the real app, which is English and Russian. Pages (including /zh/) are checked for every site language
// unless --lang narrows both.
const langArg = arg("lang", "");
const chapterLangs = (langArg || "en,ru").split(",");
const pageLangs = (langArg || siteConfig.languages.join(",")).split(",");
const chaptersSrc = readFileSync(resolve(import.meta.dirname, "../src/demo/protocol.ts"), "utf8");
const all = [...(/CHAPTERS\s*=\s*\[([^\]]*)\]/.exec(chaptersSrc)?.[1] ?? "").matchAll(/"([a-z-]+)"/g)].map((m) => m[1]);
const chapters = arg("only", all.join(",")).split(",");
const TIMEOUT = 90_000;

if (!existsSync(join(DIST, "demo/demo.html"))) {
  console.error("packages/site/dist is not built: npm run build:site");
  process.exit(1);
}

const published = JSON.parse(readFileSync(resolve(import.meta.dirname, "../.build/data.json"), "utf8"));
const docs = docsCheckPlan(published, siteConfig.languages);
assertPublishedSeo(readFileSync(join(DIST, "sitemap.xml"), "utf8"), readFileSync(join(DIST, "robots.txt"), "utf8"), {
  origin: published.origin,
  base: published.base,
  languages: siteConfig.languages,
  pagePaths: PAGES.map(pagePath),
  docSlugs: docs.slugs,
  docLanguages: docs.docLanguages,
});
const gaId = gaMeasurementId(process.env.GA_MEASUREMENT_ID !== undefined ? process.env.GA_MEASUREMENT_ID : siteConfig.gaMeasurementId);
const homes = Object.fromEntries(siteConfig.languages.map((lang) => [lang, readFileSync(join(DIST, lang, "index.html"), "utf8")]));
const docsPages = Object.fromEntries(siteConfig.languages.map((lang) => [lang, readFileSync(join(DIST, lang, "docs/index.html"), "utf8")]));
const chooser = readFileSync(join(DIST, "index.html"), "utf8");
if (!chooser.includes("location.search")) throw new Error("the language redirect drops the query string");
if (!chooser.includes("简体中文") || !chooser.includes(`${published.base}zh/`)) throw new Error("the language chooser is missing Simplified Chinese");
const homeZh = homes.zh;
if (!homeZh.includes('<html lang="zh"')) throw new Error("the Chinese home page is not lang=zh");
if (!homeZh.includes('rel="canonical"') || !homeZh.includes("/zh/")) throw new Error("the Chinese home page is missing its canonical URL");
if (!homeZh.includes('hreflang="zh"') || !homeZh.includes('hreflang="en"') || !homeZh.includes('hreflang="ru"') || !homeZh.includes('hreflang="x-default"'))
  throw new Error("the Chinese home page is missing hreflang alternates");
if (!homeZh.includes('property="og:locale" content="zh_CN"')) throw new Error("the Chinese home page is missing og:locale zh_CN");
if (!readFileSync(join(DIST, "sitemap.xml"), "utf8").includes("/zh/")) throw new Error("sitemap.xml has no Simplified Chinese pages");
if (gaId) {
  for (const lang of siteConfig.languages) {
    for (const [file, html] of [[`/${lang}/`, homes[lang]], [`/${lang}/docs/`, docsPages[lang]]]) {
      if (!html.includes(`https://www.googletagmanager.com/gtag/js?id=${gaId}`)) throw new Error(`${file} is missing the GA4 snippet`);
    }
  }
  if (!homes.en.includes('data-ga="download"') || !homes.en.includes('data-ga="testflight"') || !homes.en.includes('data-ga="github"'))
    throw new Error("the landing page is missing a Download, TestFlight or GitHub analytics anchor");
  if (chooser.includes("googletagmanager.com")) throw new Error("the language chooser loads GA4 and would count the visit twice");
} else if ([...Object.values(homes), ...Object.values(docsPages), chooser].some((html) => html.includes("googletagmanager.com"))) {
  throw new Error("analytics was injected with no measurement ID");
}
console.log(`[site] sitemap, robots and analytics (${gaId || "off"}) ok`);

const failures = [];
// The worked examples (src/flows.ts), the ones the demo plays (src/demo/order.ts: each has a "Watch it play" button on
// the landing page and in its part of the flows page), and the mechanisms of the landing page's switcher.
const flowsSrc = readFileSync(resolve(import.meta.dirname, "../src/flows.ts"), "utf8");
const flowIds = [...(/FLOW_IDS[^=]*=\s*\[([^\]]*)\]/.exec(flowsSrc)?.[1] ?? "").matchAll(/"([a-z-]+)"/g)].map((m) => m[1]);
if (!flowIds.length) failures.push("src/flows.ts: FLOW_IDS not found");
const featureIds = [...(/BLOCK_IDS\s*=\s*\[([^\]]*)\]/.exec(readFileSync(resolve(import.meta.dirname, "../src/sections/Features.tsx"), "utf8"))?.[1] ?? "").matchAll(/"([a-z-]+)"/g)].map((m) => m[1]);
if (!featureIds.length) failures.push("src/sections/Features.tsx: BLOCK_IDS not found");
const orderSrc = readFileSync(resolve(import.meta.dirname, "../src/demo/order.ts"), "utf8");
const flowChapters = [...(/FLOW_CHAPTERS[^=]*=\s*\{([\s\S]*?)\n\};/.exec(orderSrc)?.[1] ?? "").matchAll(/(\w+):\s*\{\s*chapter:\s*"([a-z-]+)"/g)].map((m) => [m[1], m[2]]);
if (!flowChapters.length) failures.push("src/demo/order.ts: FLOW_CHAPTERS not found");
/** The demo frames on the page, each with the section and the flow's part it stands in (none: full screen) and whether it came up. */
const demoFrames = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("iframe")].map((f) => ({
      src: f.getAttribute("src") ?? "",
      section: f.closest("main > section")?.id ?? null,
      part: f.closest("section[data-flow]")?.id ?? null,
      full: !!f.closest("[role=dialog]"),
      said: f.contentWindow?.__demo?.last?.type ?? null,
    })),
  );
const cameUp = (page, chapter) =>
  page.waitForFunction(
    (id) => {
      const frames = [...document.querySelectorAll("iframe")];
      const t = frames.length === 1 && frames[0].src.includes(`chapter=${id}&`) ? frames[0].contentWindow?.__demo?.last?.type : null;
      return t === "ready" || t === "playing" || t === "ended";
    },
    chapter,
    { timeout: 30_000 },
  );

// The landing page as it is prerendered: every flow of the explorer and every mechanism of the switcher is in the HTML
// (search engines, a reader without scripts), not only the one on screen.
const escaped = (text) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#x27;");
for (const lang of siteConfig.languages) {
  const words = JSON.parse(readFileSync(resolve(import.meta.dirname, `../src/locales/${lang}.json`), "utf8"));
  const keys = [...flowIds.flatMap((id) => [`flows.${id}.title`, `flows.${id}.card`, `flows.${id}.l1`]), ...featureIds.flatMap((id) => [`feature.${id}.title`, `feature.${id}.text`, `feature.${id}.p3`])];
  for (const key of keys) if (!words[key] || !homes[lang].includes(escaped(words[key]))) failures.push(`/${lang}/: the prerendered page does not have ${key}`);
  const panels = [...homes[lang].matchAll(/<div role="tabpanel" id="(flow|feature)-panel-([a-z-]+)"[^>]*>/g)];
  const off = panels.filter((m) => m[0].includes("data-inactive")).map((m) => m[2]);
  if (panels.map((m) => m[2]).join() !== [...flowIds, ...featureIds].join() || off.join() !== [...flowIds.slice(1), ...featureIds.slice(1)].join())
    failures.push(`/${lang}/: the prerendered panels are ${panels.map((m) => m[2]).join(", ")}, not chosen: ${off.join(", ")}`);
}

const base = builtBase();
const server = await serve({ port: 0, base });
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });

/** Console errors, page errors and the demo hub's unknown routes, per page. */
function watch(page, label) {
  const problems = [];
  page.on("console", (m) => {
    const text = m.text();
    if (m.type() === "error" || text.includes("[demo] unknown route") || text.includes("[demo] chapter failed")) problems.push(`${m.type()}: ${text}`);
  });
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  page.on("requestfailed", (r) => {
    // Leaving a page cancels what it was loading; that is not a failure.
    if (!/ERR_ABORTED/.test(r.failure()?.errorText ?? "")) problems.push(`request failed: ${r.url()} ${r.failure()?.errorText}`);
  });
  return () => problems.map((p) => `${label}: ${p}`);
}

// 1. The landing page: the live window comes up, the parts are there in order, every link within the page leads to one
// of them, the flow explorer shows eight flows with the first one chosen, another is picked by a click and the next by
// the keyboard, "Watch it play" plays the flow's chapter in the first screen's window (full screen on a phone), the
// mechanisms' switcher shows one block at a time and stays low, and nothing is wider than a phone's screen.
const visiblePanels = (page, part, mark) =>
  page.evaluate(
    ([part, mark]) => {
      const seen = (el) => getComputedStyle(el).display !== "none" && getComputedStyle(el).visibility !== "hidden";
      return {
        tabs: [...document.querySelectorAll(`#${part} [role=tab]`)].map((b) => b.dataset.tab),
        chosen: [...document.querySelectorAll(`#${part} [role=tab][aria-selected=true]`)].map((b) => b.dataset.tab),
        panels: [...document.querySelectorAll(`#${part} [role=tabpanel]`)].map((p) => p.getAttribute(mark)),
        shown: [...document.querySelectorAll(`#${part} [role=tabpanel]`)].filter(seen).map((p) => p.getAttribute(mark)),
        focus: document.activeElement?.closest(`#${part}`) ? (document.activeElement.dataset.tab ?? null) : null,
      };
    },
    [part, mark],
  );
/** The mechanisms' section is meant to fit a laptop's screen: about 900px at 1440px wide. */
const FEATURES_MAX = 940;
for (const lang of pageLangs) {
  const page = await context.newPage();
  const path = `/${lang}/`;
  const problems = watch(page, path);
  const res = await page.goto(`${origin}${base}${lang}/`, { waitUntil: "load" });
  if (!res?.ok()) failures.push(`${path}: HTTP ${res?.status()}`);
  try {
    await page.waitForFunction(() => {
      const w = document.querySelector("iframe")?.contentWindow;
      const t = w?.__demo?.last?.type;
      return t === "ready" || t === "playing" || t === "ended";
    }, null, { timeout: 30_000 });
  } catch {
    failures.push(`${path}: the window's demo never said it was ready`);
  }
  const title = await page.title();
  if (!title.includes("Piomio")) failures.push(`${path}: title "${title}"`);
  const seen = await page.evaluate(() => ({
    parts: [...document.querySelectorAll("main > section")].map((s) => s.id),
    dead: [...document.querySelectorAll('a[href^="#"]')].map((a) => a.getAttribute("href")).filter((h) => !document.getElementById(h.slice(1))),
    watch: [...document.querySelectorAll("#flows button[data-flow-watch]")].map((b) => [b.closest("[data-flow-panel]")?.getAttribute("data-flow-panel"), b.getAttribute("data-flow-watch")].join(":")),
    whole: [...document.querySelectorAll("#flows a[data-flow-whole]")].map((a) => a.getAttribute("href")),
  }));
  if (seen.parts.join() !== HOME_PARTS.join()) failures.push(`${path}: the page's parts are ${seen.parts.join(", ")}`);
  if (seen.dead.length) failures.push(`${path}: links to parts that are not there: ${seen.dead.join(", ")}`);
  if (seen.watch.join() !== flowChapters.map((f) => f.join(":")).join()) failures.push(`${path}: "Watch it play" stands in ${seen.watch.join(", ") || "no flow"}`);
  if (seen.whole.join() !== flowIds.map((id) => `${base}${lang}/flows/#${id}`).join()) failures.push(`${path}: "The whole flow" leads to ${seen.whole.join(", ")}`);
  const flowsAt = () => visiblePanels(page, "flows", "data-flow-panel");
  const featuresAt = () => visiblePanels(page, "features", "data-feature");
  const first = await flowsAt();
  if (first.tabs.join() !== flowIds.join() || first.panels.join() !== flowIds.join() || first.chosen.join() !== flowIds[0] || first.shown.join() !== flowIds[0])
    failures.push(`${path}: the flow explorer opens as ${JSON.stringify(first)}`);
  const blocks = await featuresAt();
  if (blocks.tabs.join() !== featureIds.join() || blocks.panels.join() !== featureIds.join() || blocks.chosen.join() !== featureIds[0] || blocks.shown.join() !== featureIds[0])
    failures.push(`${path}: the mechanisms open as ${JSON.stringify(blocks)}`);
  try {
    // Another flow by a click, the one after it by the keyboard.
    await page.click(`#flows [role=tab][data-tab="${flowIds[4]}"]`);
    const picked = await flowsAt();
    if (picked.chosen.join() !== flowIds[4] || picked.shown.join() !== flowIds[4]) failures.push(`${path}: after picking ${flowIds[4]}: ${JSON.stringify(picked)}`);
    await page.keyboard.press("ArrowDown");
    const next = await flowsAt();
    if (next.chosen.join() !== flowIds[5] || next.shown.join() !== flowIds[5] || next.focus !== flowIds[5]) failures.push(`${path}: after the arrow key: ${JSON.stringify(next)}`);
    await page.click(`#features [role=tab][data-tab="${featureIds.at(-1)}"]`);
    const block = await featuresAt();
    if (block.chosen.join() !== featureIds.at(-1) || block.shown.join() !== featureIds.at(-1)) failures.push(`${path}: after picking the mechanism ${featureIds.at(-1)}: ${JSON.stringify(block)}`);
    // "Watch it play": the flow's chapter in the window of the first screen, which comes into view.
    const [flow, chapter] = flowChapters.at(-1);
    await page.click(`#flows [role=tab][data-tab="${flow}"]`);
    await page.click(`#flows [data-flow-panel="${flow}"] button[data-flow-watch]`);
    await cameUp(page, chapter);
    const frames = await demoFrames(page);
    if (frames.length !== 1 || frames[0].section !== "demo" || frames[0].full) failures.push(`${path}: after "Watch it play" in ${flow}: ${JSON.stringify(frames)}`);
    await page.waitForFunction(() => {
      const top = document.getElementById("demo").getBoundingClientRect().top;
      const r = document.querySelector("#demo iframe")?.getBoundingClientRect();
      return !!r && top > -8 && top < 120 && r.top < innerHeight && r.bottom > 0;
    }, null, { timeout: 5000 });
    // The mechanisms on a laptop's screen.
    await page.setViewportSize({ width: 1440, height: 900 });
    const tall = await page.evaluate(() => Math.round(document.getElementById("features").getBoundingClientRect().height));
    if (tall > FEATURES_MAX) failures.push(`${path}: the mechanisms' section is ${tall}px tall at 1440px wide (at most ${FEATURES_MAX})`);
    // On a phone the flows are a row of chips, and a flow plays full screen among the flows' chapters.
    await page.setViewportSize({ width: 375, height: 800 });
    const [phoneFlow, phoneChapter] = flowChapters[0];
    await page.click(`#flows [role=tab][data-tab="${phoneFlow}"]`);
    await page.click(`#flows [data-flow-panel="${phoneFlow}"] button[data-flow-watch]`);
    await cameUp(page, phoneChapter);
    const story = await demoFrames(page);
    if (story.length !== 1 || !story[0].full) failures.push(`${path}: on a phone, after "Watch it play" in ${phoneFlow}: ${JSON.stringify(story)}`);
    await page.click("[role=dialog] button[data-story-close]");
    await page.waitForFunction(() => !document.querySelector("[role=dialog]"), null, { timeout: 5000 });
  } catch (e) {
    failures.push(`${path}: the explorer and the switcher: ${String(e.message ?? e).split("\n")[0]} ${JSON.stringify(await demoFrames(page))}`);
  }
  failures.push(...problems());
  page.removeAllListeners();
  await page.setViewportSize({ width: 375, height: 800 });
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  if (wide > 0) failures.push(`${path}: ${wide}px wider than a 375px screen`);
  await page.close();
  console.log(`page ${path} checked (${seen.parts.length} parts, ${first.tabs.length} flows, ${blocks.tabs.length} mechanisms)`);
}

// 1b. The same page for a reader without scripts: every flow and every mechanism is on it, one under another.
{
  const plain = await browser.newContext({ viewport: { width: 1280, height: 860 }, javaScriptEnabled: false });
  for (const lang of pageLangs) {
    const page = await plain.newPage();
    await page.goto(`${origin}${base}${lang}/`, { waitUntil: "domcontentloaded" });
    const shown = await page.evaluate(() => [...document.querySelectorAll("#flows [role=tabpanel], #features [role=tabpanel]")].filter((p) => getComputedStyle(p).display !== "none" && getComputedStyle(p).visibility !== "hidden" && p.getBoundingClientRect().height > 0).length);
    if (shown !== flowIds.length + featureIds.length) failures.push(`/${lang}/ without scripts: ${shown} of ${flowIds.length + featureIds.length} panels are shown`);
    await page.close();
  }
  await plain.close();
  console.log("the landing page without scripts checked");
}

// 2. The server guide: prerendered, hydrated without a mismatch, its language switch pointing at the guide.
for (const lang of pageLangs) {
  const page = await context.newPage();
  const problems = watch(page, `/${lang}/server/`);
  const res = await page.goto(`${origin}${base}${lang}/server/`, { waitUntil: "networkidle" });
  if (!res?.ok()) failures.push(`/${lang}/server/: HTTP ${res?.status()}`);
  const seen = await page.evaluate(() => ({
    page: document.documentElement.dataset.page,
    parts: ["hub", "computer", "address", "trouble"].filter((id) => document.getElementById(id)).length,
    other: [...document.querySelectorAll("a[hreflang]")].map((a) => a.getAttribute("href")),
  }));
  if (seen.page !== "server" || seen.parts !== 4) failures.push(`/${lang}/server/: ${JSON.stringify(seen)}`);
  if (!seen.other.every((h) => h?.endsWith("/server/"))) failures.push(`/${lang}/server/: language links ${seen.other.join(", ")}`);
  failures.push(...problems());
  await page.close();
  console.log(`page /${lang}/server/ checked`);
}

// 3. The worked examples: prerendered, hydrated without a mismatch, every flow there, the language switch on the same
// page, nothing wider than a phone's screen, and every docs link leading to a heading that page really has.
for (const lang of pageLangs) {
  const page = await context.newPage();
  const path = `/${lang}/flows/`;
  const problems = watch(page, path);
  const res = await page.goto(`${origin}${base}${lang}/flows/`, { waitUntil: "networkidle" });
  if (!res?.ok()) failures.push(`${path}: HTTP ${res?.status()}`);
  const seen = await page.evaluate(() => ({
    page: document.documentElement.dataset.page,
    flows: [...document.querySelectorAll("section[data-flow]")].map((s) => s.id),
    index: [...document.querySelectorAll("article > header nav a")].map((a) => a.getAttribute("href")),
    other: [...document.querySelectorAll("a[hreflang]")].map((a) => a.getAttribute("href")),
    docs: [...new Set([...document.querySelectorAll("section[data-flow] a[href*='/docs/']")].map((a) => a.href))],
  }));
  if (seen.page !== "flows" || seen.flows.join() !== flowIds.join()) failures.push(`${path}: ${JSON.stringify({ page: seen.page, flows: seen.flows })}`);
  if (seen.index.join() !== flowIds.map((id) => `#${id}`).join()) failures.push(`${path}: the list of flows links to ${seen.index.join(", ")}`);
  if (!seen.other.every((h) => h?.endsWith("/flows/"))) failures.push(`${path}: language links ${seen.other.join(", ")}`);
  if (!seen.docs.length) failures.push(`${path}: no links into the docs`);
  // The demo in the page: nothing of it before the reader asks, then one window at a time in the flow's own part.
  const buttons = await page.evaluate(() => [...document.querySelectorAll("button[data-flow-play]")].map((b) => [b.closest("section[data-flow]")?.id, b.getAttribute("data-flow-play")].join(":")));
  if (buttons.join() !== flowChapters.map((f) => f.join(":")).join()) failures.push(`${path}: "Watch it play" stands in ${buttons.join(", ") || "no flow"}`);
  if ((await demoFrames(page)).length) failures.push(`${path}: a demo frame is loaded before the reader asked for it`);
  try {
    for (const [flow, chapter] of flowChapters.slice(0, 2)) {
      await page.click(`section#${flow} button[data-flow-play]`);
      await cameUp(page, chapter);
      const frames = await demoFrames(page);
      if (frames.length !== 1 || frames[0].part !== flow) failures.push(`${path}: after "Watch it play" in ${flow}: ${JSON.stringify(frames)}`);
    }
    await page.click("[data-flow-demo] button");
    if ((await demoFrames(page)).length) failures.push(`${path}: the demo stays after it was closed`);
    // On a phone the flow plays full screen, like the landing page's chapters.
    await page.setViewportSize({ width: 375, height: 800 });
    const [flow, chapter] = flowChapters.at(-1);
    await page.click(`section#${flow} button[data-flow-play]`);
    await cameUp(page, chapter);
    const frames = await demoFrames(page);
    if (frames.length !== 1 || !frames[0].full) failures.push(`${path}: on a phone, after "Watch it play" in ${flow}: ${JSON.stringify(frames)}`);
    await page.click("[role=dialog] button[data-story-close]");
    await page.waitForFunction(() => !document.querySelector("iframe"), null, { timeout: 5000 });
  } catch (e) {
    failures.push(`${path}: the flows' demo: ${String(e.message ?? e).split("\n")[0]} ${JSON.stringify(await demoFrames(page))}`);
  }
  await page.setViewportSize({ width: 1280, height: 860 });
  failures.push(...problems());
  page.removeAllListeners();
  await page.setViewportSize({ width: 375, height: 800 });
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  if (wide > 0) failures.push(`${path}: ${wide}px wider than a 375px screen`);
  await page.setViewportSize({ width: 1280, height: 860 });
  // Each docs page once, with all the headings the flows point at on it.
  const byPage = new Map();
  for (const href of seen.docs) {
    const u = new URL(href);
    byPage.set(u.pathname, [...(byPage.get(u.pathname) ?? []), decodeURIComponent(u.hash.slice(1))]);
  }
  for (const [pathname, ids] of byPage) {
    const html = await context.request.get(`${origin}${pathname}`);
    const text = html.ok() ? await html.text() : "";
    for (const id of ids) if (!id || !text.includes(` id="${id}"`)) failures.push(`${path}: ${pathname}#${id} is not a heading of that page`);
  }
  await page.close();
  console.log(`page ${path} checked (${seen.docs.length} docs links)`);
}

// 3b. The pages for one kind of reader each (/<lang>/for/<audience>/): prerendered, hydrated without a mismatch, every
// block there and in the page's own list, the language switch on the same page, nothing wider than a phone's screen,
// every docs link leading to a heading that page really has and every flow link to a flow of the flows page; the
// landing page and every footer lead to all of them.
const pagesSrc = readFileSync(resolve(import.meta.dirname, "../src/pages.ts"), "utf8");
const audienceIds = [...(/AUDIENCE_IDS[^=]*=\s*\[([^\]]*)\]/.exec(pagesSrc)?.[1] ?? "").matchAll(/"([a-z-]+)"/g)].map((m) => m[1]);
if (!audienceIds.length) failures.push("src/pages.ts: AUDIENCE_IDS not found");
for (const lang of pageLangs) {
  const flowsHtml = await (await context.request.get(`${origin}${base}${lang}/flows/`)).text();
  const homeHtml = await (await context.request.get(`${origin}${base}${lang}/`)).text();
  for (const id of audienceIds) {
    const page = await context.newPage();
    const path = `/${lang}/for/${id}/`;
    const problems = watch(page, path);
    const res = await page.goto(`${origin}${base}${lang}/for/${id}/`, { waitUntil: "networkidle" });
    if (!res?.ok()) failures.push(`${path}: HTTP ${res?.status()}`);
    const seen = await page.evaluate(() => ({
      page: document.documentElement.dataset.page,
      title: document.querySelector("article h1")?.textContent ?? "",
      blocks: [...document.querySelectorAll("section[data-block]")].map((s) => s.id),
      index: [...document.querySelectorAll("article > header nav a")].map((a) => a.getAttribute("href")),
      other: [...document.querySelectorAll("header a[hreflang]")].map((a) => a.getAttribute("href")),
      docs: [...new Set([...document.querySelectorAll("section[data-block] a[href*='/docs/']")].map((a) => a.href))],
      flows: [...new Set([...document.querySelectorAll("a[data-flow-link]")].map((a) => a.href))],
      others: [...document.querySelectorAll("a[data-audience-link]")].map((a) => a.getAttribute("href")),
      footer: [...document.querySelectorAll("body footer a[href*='/for/']")].map((a) => a.getAttribute("href")),
    }));
    if (seen.page !== id || !seen.title || seen.blocks.length < 4) failures.push(`${path}: ${JSON.stringify({ page: seen.page, title: seen.title, blocks: seen.blocks })}`);
    if (seen.index.join() !== seen.blocks.map((b) => `#${b}`).join()) failures.push(`${path}: the list of blocks links to ${seen.index.join(", ")}`);
    if (!seen.other.length || !seen.other.every((h) => h?.endsWith(`/for/${id}/`))) failures.push(`${path}: language links ${seen.other.join(", ")}`);
    if (seen.docs.length < seen.blocks.length) failures.push(`${path}: ${seen.docs.length} links into the docs for ${seen.blocks.length} blocks`);
    if (!seen.flows.length) failures.push(`${path}: no links to the flows`);
    if (seen.others.length !== audienceIds.length - 1) failures.push(`${path}: links to the other pages: ${seen.others.join(", ")}`);
    for (const other of audienceIds) if (!seen.footer.some((h) => h?.endsWith(`/${lang}/for/${other}/`))) failures.push(`${path}: the footer has no link to /for/${other}/`);
    failures.push(...problems());
    page.removeAllListeners();
    await page.setViewportSize({ width: 375, height: 800 });
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (wide > 0) failures.push(`${path}: ${wide}px wider than a 375px screen`);
    await page.setViewportSize({ width: 1280, height: 860 });
    for (const href of seen.flows) {
      const flow = decodeURIComponent(new URL(href).hash.slice(1));
      if (!flow || !flowsHtml.includes(` id="${flow}"`)) failures.push(`${path}: ${href} is not a flow of the flows page`);
    }
    // Each docs page once, with all the headings the blocks point at on it.
    const byPage = new Map();
    for (const href of seen.docs) {
      const u = new URL(href);
      byPage.set(u.pathname, [...(byPage.get(u.pathname) ?? []), decodeURIComponent(u.hash.slice(1))]);
    }
    for (const [pathname, ids] of byPage) {
      const html = await context.request.get(`${origin}${pathname}`);
      const text = html.ok() ? await html.text() : "";
      for (const anchor of ids) if (!anchor || !text.includes(` id="${anchor}"`)) failures.push(`${path}: ${pathname}#${anchor} is not a heading of that page`);
    }
    if (!homeHtml.includes(`href="${base}${lang}/for/${id}/"`)) failures.push(`/${lang}/: no link to ${path}`);
    await page.close();
    console.log(`page ${path} checked (${seen.blocks.length} blocks, ${seen.docs.length} docs links, ${seen.flows.length} flow links)`);
  }
}

// 4. The docs: every page of the newest line, prerendered and hydrated without a mismatch, its language links and its
// sidebar on the same page, its Markdown next to it; the versioned copy of the overview.
const slugs = docs.slugs;
for (const lang of pageLangs) {
  const page = await context.newPage();
  for (const [slug, prefix] of docs.routes) {
    const path = `/${lang}/docs/${prefix}${slug === "index" ? "" : `${slug}/`}`;
    const problems = watch(page, path);
    const res = await page.goto(`${origin}${base}${path.slice(1)}`, { waitUntil: "networkidle" });
    if (!res?.ok()) failures.push(`${path}: HTTP ${res?.status()}`);
    const seen = await page.evaluate(() => ({
      page: document.documentElement.dataset.page,
      title: document.querySelector("article h1")?.textContent ?? "",
      other: [...document.querySelectorAll("header a[hreflang]")].map((a) => a.getAttribute("href")),
      current: [...document.querySelectorAll('aside nav a[aria-current="page"]')].map((a) => a.getAttribute("href")),
    }));
    const tail = `docs/${prefix}${slug === "index" ? "" : `${slug}/`}`;
    if (seen.page !== "docs" || !seen.title) failures.push(`${path}: ${JSON.stringify(seen)}`);
    if (!seen.other.every((h) => h?.endsWith(tail))) failures.push(`${path}: language links ${seen.other.join(", ")}`);
    if (!seen.current.every((h) => h?.endsWith(tail)) || !seen.current.length) failures.push(`${path}: sidebar marks ${seen.current.join(", ")}`);
    failures.push(...problems());
    page.removeAllListeners();
  }
  const md = await context.request.get(`${origin}${base}${lang}/docs/${slugs[1]}.md`);
  if (!md.ok() || !(await md.text()).startsWith("---")) failures.push(`/${lang}/docs/${slugs[1]}.md: not the page's Markdown`);
  await page.close();
  console.log(`docs /${lang}/docs/: ${slugs.length} pages checked`);
}

// A chapter may open after a previous tab closed mid-reply. Keep a streaming snapshot on the
// site's origin: every fresh demo world must ignore it, and must leave the device's cache alone.
const cacheProbe = await context.newPage();
await cacheProbe.goto(`${origin}${base}robots.txt`);
await cacheProbe.evaluate(async () => {
  const db = await new Promise((resolve, reject) => {
    const req = indexedDB.open("piomio-cache", 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("data")) db.createObjectStore("data");
      if (!db.objectStoreNames.contains("media")) db.createObjectStore("media", { keyPath: "url" }).createIndex("at", "at");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  await new Promise((resolve, reject) => {
    const tx = db.transaction("data", "readwrite");
    for (const agent of ["pio", "ada", "leo", "bit"]) {
      const id = `dlg_${agent}`;
      tx.objectStore("data").put([{ id: `cache-poison-${id}`, conversationId: id, role: "assistant", parts: [], status: "streaming", createdAt: new Date().toISOString() }], `messages:${id}`);
    }
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
  db.close();
});
await cacheProbe.close();

// 5. Every chapter, in every language, to its end.
for (const lang of chapterLangs)
  for (const chapter of chapters) {
    const page = await context.newPage();
    const problems = watch(page, `${lang}/${chapter}`);
    const started = Date.now();
    await page.goto(`${origin}${base}demo/demo.html?lang=${lang}&chapter=${chapter}&autoplay=1&speed=${speed}`, { waitUntil: "load" });
    let outcome = "timeout";
    try {
      const handle = await page.waitForFunction(
        () => {
          const last = window.__demo?.last;
          return last && (last.type === "ended" || (last.type === "failed" && last.message !== "no service worker")) ? last : null;
        },
        null,
        { timeout: TIMEOUT, polling: 250 },
      );
      const last = await handle.jsonValue();
      outcome = last.type === "ended" ? "ended" : `failed: ${last.message}`;
      if (last.chapter !== chapter) outcome += ` (played "${last.chapter}": no such chapter yet)`;
    } catch {
      /* timeout */
    }
    const secs = ((Date.now() - started) / 1000).toFixed(1);
    if (!outcome.startsWith("ended")) failures.push(`${lang}/${chapter}: ${outcome}`);
    failures.push(...problems());
    console.log(`${lang}/${chapter}: ${outcome} in ${secs}s`);
    await page.close();
  }

await browser.close();
server.close();

if (failures.length) {
  console.error(`\n${failures.length} problem(s):\n${failures.map((f) => `  - ${f}`).join("\n")}`);
  process.exit(1);
}
console.log("\nsite checks passed");
