// Prerendering (scripts/prerender.mjs): a page's markup and its <head> for one language (on the landing page with
// structured data for search engines: the app and the FAQ; on the worked examples, their list; on a page for one kind
// of reader, its blocks), a docs page's, and llms.txt for agents that read the site.

import { renderToString } from "react-dom/server";
import { siteConfig, type Lang } from "../site.config";
import { App } from "./App";
import { data } from "./data";
import { translator, type MessageKey } from "./i18n";
import { audience } from "./audiences";
import { FAQ } from "./sections/Sections";
import { FLOWS } from "./flows";
import { AUDIENCE_IDS, PAGES, isAudience, pagePath, type AudienceId, type Page } from "./pages";
import { parseDoc } from "./docs/markdown";
import { docHref, type DocPageData } from "./docs/page";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Open Graph locale tags. The path and html lang stay the short code (`zh`); this is the regional tag. */
const OG_LOCALE: Record<Lang, string> = { en: "en_US", ru: "ru_RU", zh: "zh_CN" };
/** JSON inside <script>: nothing in it may close the tag. */
const ld = (o: object) => `<script type="application/ld+json">${JSON.stringify(o).replace(/</g, "\\u003c")}</script>`;

export { PAGES, pagePath };

/** The <head> tags every page has: title, description, its address in each language, the card for links. */
function headTags(o: { lang: Lang; title: string; description: string; url: (lang: Lang) => string; canonical: string; article: boolean; noindex?: boolean; languages?: readonly Lang[] }): string[] {
  const t = translator(o.lang);
  return [
    `<title>${esc(o.title)}</title>`,
    `<meta name="description" content="${esc(o.description)}" />`,
    ...(o.noindex ? [`<meta name="robots" content="noindex" />`] : []),
    `<link rel="canonical" href="${o.canonical}" />`,
    ...(o.languages ?? siteConfig.languages).map((l) => `<link rel="alternate" hreflang="${l}" href="${o.url(l)}" />`),
    `<link rel="alternate" hreflang="x-default" href="${o.url("en")}" />`,
    `<meta property="og:type" content="${o.article ? "article" : "website"}" />`,
    `<meta property="og:site_name" content="Piomio" />`,
    `<meta property="og:locale" content="${OG_LOCALE[o.lang]}" />`,
    `<meta property="og:title" content="${esc(o.title)}" />`,
    `<meta property="og:description" content="${esc(o.description)}" />`,
    `<meta property="og:url" content="${o.url(o.lang)}" />`,
    `<meta property="og:image" content="${data.origin}${data.base}og-${o.lang}.png" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    `<meta property="og:image:alt" content="${esc(t("meta.ogAlt"))}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${esc(o.title)}" />`,
    `<meta name="twitter:description" content="${esc(o.description)}" />`,
    `<meta name="twitter:image" content="${data.origin}${data.base}og-${o.lang}.png" />`,
  ];
}

export function render(lang: Lang, which: Page = "home"): { html: string; head: string } {
  const t = translator(lang);
  const page = (l: string) => `${data.origin}${data.base}${l}/${pagePath(which)}`;
  const home = which === "home";
  const head = headTags({
    lang,
    title: t(home ? "meta.title" : isAudience(which) ? `for.${which}.meta.title` : `${which as "server" | "flows"}.meta.title`),
    description: t(home ? "meta.description" : isAudience(which) ? `for.${which}.meta.description` : `${which as "server" | "flows"}.meta.description`),
    url: page,
    canonical: page(lang),
    article: !home,
  });
  if (home)
    head.push(
    ld({
      "@context": "https://schema.org",
      "@type": "SoftwareApplication",
      name: "Piomio",
      description: t("meta.description"),
      url: page(lang),
      inLanguage: lang,
      applicationCategory: "ProductivityApplication",
      operatingSystem: "macOS, Windows, Linux",
      license: "https://www.apache.org/licenses/LICENSE-2.0",
      offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
      downloadUrl: data.release.page,
      ...(data.release.version ? { softwareVersion: data.release.version } : {}),
      codeRepository: `https://github.com/${data.repo}`,
    }),
    ld({
      "@context": "https://schema.org",
      "@type": "FAQPage",
      inLanguage: lang,
      mainEntity: FAQ.map((n) => ({ "@type": "Question", name: t(`faq.q${n}`), acceptedAnswer: { "@type": "Answer", text: t(`faq.a${n}`) } })),
    }),
    );
  if (which === "flows")
    head.push(
      ld({
        "@context": "https://schema.org",
        "@type": "ItemList",
        name: t("flows.title"),
        inLanguage: lang,
        itemListElement: FLOWS.map((f, i) => ({ "@type": "ListItem", position: i + 1, name: t(`flows.${f.id}.title`), url: `${page(lang)}#${f.id}` })),
      }),
    );
  if (isAudience(which))
    head.push(
      ld({
        "@context": "https://schema.org",
        "@type": "ItemList",
        name: t(`for.${which}.title`),
        description: t(`for.${which}.meta.description`),
        inLanguage: lang,
        itemListElement: audience(which).blocks.map((b, i) => ({ "@type": "ListItem", position: i + 1, name: t(`for.${which}.${b.id}.title` as MessageKey), url: `${page(lang)}#${b.id}` })),
      }),
    );
  return { html: renderToString(<App lang={lang} page={which} />), head: head.join("\n    ") };
}

/**
 * A docs page. The newest line's pages exist twice, at /<lang>/docs/… and /<lang>/docs/<line>/…; the first is the
 * canonical one. An older line's pages are their own and stay out of search results.
 */
export function renderDoc(doc: DocPageData): { html: string; head: string } {
  const t = translator(doc.lang);
  const { meta } = parseDoc(doc.source);
  const url = (l: string, prefix = doc.prefix) => `${data.origin}${docHref(data.base, l, prefix, doc.slug)}`;
  const head = headTags({
    lang: doc.lang,
    title: doc.slug === "index" ? meta.title : `${meta.title} · ${t("docs.meta.suffix")}`,
    description: meta.description,
    url: (l) => url(l),
    canonical: doc.version.current ? url(doc.sourceLang ?? doc.lang, "") : url(doc.sourceLang ?? doc.lang),
    languages: doc.translatedLangs,
    article: true,
    noindex: !doc.version.current,
  });
  return { html: renderToString(<App lang={doc.lang} page="docs" doc={doc} />), head: head.join("\n    ") };
}

/** The pages for one kind of reader each, for llms.txt: the link's words and what the page holds (English, like everything written for models). */
const LLMS_AUDIENCES: Record<AudienceId, [string, string]> = {
  solo: ["For a solo engineer", "what the hub does for one engineer with several repositories (tasks side by side on their own branches and worktrees through one workflow, the limits on what runs at once, where a task stops for the person, what it costs on their own plans) and what it does not do"],
  team: ["For an engineer on a team", "a hub belongs to one person (one password, no accounts, roles or shared workspace): what that person's hub does inside a team's process (pull requests on GitHub, GitLab or Bitbucket from their own account, a review on another brain before colleagues look, CI checks and trackers as signals), what colleagues see, and what is missing"],
  "self-hosted": ["On your own server", "why and how to keep the hub on a Linux server (the three ways to use a server, replicas and who leads, what runs where, the link from anywhere and the ports, updates and backups) and what the server needs from its owner"],
};

/**
 * llms.txt: what Piomio is and where to read more, for agents (English, like everything written for models), with the
 * docs' pages as Markdown.
 */
export function llmsTxt(docs: Array<{ slug: string; title: string; description: string }> = []): string {
  const t = translator("en");
  const repo = `https://github.com/${data.repo}`;
  return `# Piomio

> ${t("meta.description")}

Piomio is a self-hosted hub that runs AI agents on the person's own computers and holds the rules of their work outside the model. It runs as a desktop app for macOS and Windows and on a Linux server (one command); several computers form one team, and a second hub can be a replica that takes the lead. Agents think with the Claude Code, Codex and Kimi Code CLIs on the person's own plans, signed in with their own accounts; a hub on a server can also take API keys (Anthropic, OpenAI, OpenRouter, DeepSeek, GLM, any OpenAI-compatible server, Ollama) when started with PIOMIO_API_KEYS=1.

In a project (a git repository on a Mac or Linux computer) a task goes through the stages of a workflow: code, review, checks, the person's decision, then the pull request and the merge, each task on its own branch and worktree. The hub runs the commands that show what "done" means and runs them again before delivery; a coder that needs a choice names its pick and goes on, and nothing is delivered on a choice the person has not seen; a task can carry a spending cap that the hub keeps (a line at 80%, a stop at the cap). What waits for the person is one list: the Inbox, a card in the chat, desktop notifications, the iPhone app, Telegram.

The same agents do personal chores (mail, a morning brief, browser tasks taught once, pages, news channels, apps on a Mac). What reaches outside (messages, posts, payments) waits for a yes: a rule, the person's own words, auto mode's reviewer or an approval card; secrets live in a vault the model never sees. Free and open source under Apache-2.0.

## Docs

${docs.map((d) => `- [${d.title}](${data.origin}${data.base}en/docs/${d.slug}.md): ${d.description}`).join("\n")}

The same pages as web pages: ${data.origin}${data.base}en/docs/ ([Russian](${data.origin}${data.base}ru/docs/)). Simplified Chinese ([简体中文](${data.origin}${data.base}zh/)) has the landing page, the server guide, the flows and the pages for each kind of reader translated; ${data.origin}${data.base}zh/docs/ serves these English pages until the guide is translated.

## More

- [README](${repo}#readme): what it does, install, configuration
- [Releases](${repo}/releases): installers for macOS and Windows
- [Website](${data.origin}${data.base}en/): live demo, features, FAQ ([Russian](${data.origin}${data.base}ru/), [简体中文](${data.origin}${data.base}zh/))
- [Flows](${data.origin}${data.base}en/flows/): eight worked examples of handing off complex work, step by step (a change across two repositories, six tasks left overnight, a webhook whose script decides before any model runs, a coder and a reviewer on two brains, a stage on another computer, a chore shown once and run by its script, an answer from the phone, a goal an agent works on by itself within a daily budget): what the person types, what the hub does by itself, where it stops for them ([Russian](${data.origin}${data.base}ru/flows/), [简体中文](${data.origin}${data.base}zh/flows/))
${AUDIENCE_IDS.map((id) => `- [${LLMS_AUDIENCES[id][0]}](${data.origin}${data.base}en/for/${id}/): ${LLMS_AUDIENCES[id][1]} ([Russian](${data.origin}${data.base}ru/for/${id}/), [简体中文](${data.origin}${data.base}zh/for/${id}/))`).join("\n")}
- [On a server](${data.origin}${data.base}en/server/): the hub on a Linux server or the server as a computer of an existing hub, signing in to a CLI there, opening the chat ([Russian](${data.origin}${data.base}ru/server/), [简体中文](${data.origin}${data.base}zh/server/))
- [Setup for agents](${siteConfig.setupGuide}): step-by-step instructions for a coding agent asked to install and set up Piomio on the machine it runs on (macOS, Windows, a Linux server)

## Install on a server

On Linux with systemd (x64 or arm64), as root:

\`\`\`
curl -fsSL ${siteConfig.installScript} | sh
\`\`\`

It creates the user \`piomio\` without sudo and runs the hub as that user's systemd service. Sign in to Claude Code, Codex or Kimi Code as that user (\`sudo -iu piomio\`); the hub uses that sign-in as it is. The chat listens on 127.0.0.1:8080: open it through \`ssh -N -L 8080:localhost:8080 root@<server>\` at http://localhost:8080 with the setup code the installer printed. With an invite link from an existing hub (\`curl -fsSL ${siteConfig.installScript} | sh -s -- https://<hub>/join/<code>\`) the server becomes a computer of that hub instead.
`;
}
