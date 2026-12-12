// The site's pages: the landing page (/<lang>/), the server guide (/<lang>/server/), the worked examples
// (/<lang>/flows/), the pages for one kind of reader each (/<lang>/for/<audience>/, src/audiences.ts) and the docs
// (/<lang>/docs/…, made from docs/guide by scripts/docs.mjs; PAGES lists only the fixed ones).

/** The readers a page is written for: a solo engineer, an engineer on a team, someone who runs the hub on a server. */
export type AudienceId = "solo" | "team" | "self-hosted";
export const AUDIENCE_IDS: readonly AudienceId[] = ["solo", "team", "self-hosted"];

export type Page = "home" | "server" | "flows" | AudienceId | "docs";
export const PAGES: readonly Page[] = ["home", "server", "flows", ...AUDIENCE_IDS];

export const isAudience = (page: string): page is AudienceId => (AUDIENCE_IDS as readonly string[]).includes(page);

/** A fixed page's address under its language, without the base: "", "server/", "flows/" or "for/solo/". */
export const pagePath = (page: Page) => (page === "home" ? "" : isAudience(page) ? `for/${page}/` : `${page}/`);

/**
 * The landing page's parts, top to bottom, by the id each one has in the page (links like `#install` lead to them).
 * The page (App.tsx), the top bar, home.test.ts and scripts/check.mjs keep to this list.
 */
export const HOME_PARTS = ["demo", "flows", "for", "features", "machines", "security", "ways", "personal", "integrations", "iphone", "window", "attention", "faq", "install"] as const;
export type HomePart = (typeof HOME_PARTS)[number];
