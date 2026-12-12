// The site's pages: the landing page (/<lang>/), the server guide (/<lang>/server/), the worked examples
// (/<lang>/flows/) and the docs (/<lang>/docs/…, made from docs/guide by scripts/docs.mjs; PAGES lists only the fixed
// ones).

export type Page = "home" | "server" | "flows" | "docs";
export const PAGES: readonly Page[] = ["home", "server", "flows"];

/** A fixed page's address under its language, without the base: "", "server/" or "flows/". */
export const pagePath = (page: Page) => (page === "home" ? "" : `${page}/`);
