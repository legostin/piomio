# HTTP client: JSON highlighting and request parameters — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** JSON highlighted in the HTTP client's bodies; a saved request called with only its parameters.

**Architecture:** A dependency-free tokenizer in the plugin's UI writes escaped HTML; the body editor overlays it under a
transparent textarea. On the server, a saved request carries `params` (description, default) for its `{{names}}`;
`http_saved` lists them, `http_save` can turn sent values into `{{names}}`, the history keeps a call's `vars`.

**Tech Stack:** TypeScript (Node type stripping), React 19, vitest, the plugin testkit.

**Spec:** `docs/superpowers/specs/2026-11-26-http-client-json-params-design.md`

## Global Constraints

- Every user-facing string in `.piomio-plugin/locales/{en,ru}.json` (parity is tested); model text stays English.
- No new dependency. Only erasable TS syntax; `.ts` imports; `import type` for types.
- Docs `docs/guide/{en,ru}/http-client.md` updated in the same commit as the change.

## Review Focus

- A `from` value that appears inside a JSON string escaped (`"a\/b"`, a quote) is still found — test in Task 2.
- A body with `{{var}}` outside strings (`"n": {{n}}`) still highlights the rest of the JSON — test in Task 1.
- A string with `<`/`&` in a response never becomes markup — test in Task 1.
- An unterminated string or a 5 MB body does not hang or break the page (cap at 200 KB) — test in Task 1.
- Non-string `vars` (`5`, `["a"]`) land as JSON text — test in Task 2.

---

### Task 1: The tokenizer

**Files:** Create `integrations/http-client/ui/src/highlight.ts`; Test `integrations/http-client/test/highlight.test.ts`

**Produces:** `highlightJson(text: string): string` (escaped HTML, spans `hc-j-key|str|num|lit|punct|var`),
`highlightPlain(text: string): string` (escaped, only `{{names}}`/`vault://` marked), `HIGHLIGHT_MAX = 200 * 1024`,
`looksJson(text, contentType): boolean`.

- [ ] Tests: keys vs string values; numbers incl. `-1.5e3`; `true/false/null`; `<b>&` escaped; `{{name}}` inside and
  outside strings marked `hc-j-var`; `vault://x#y` inside a string marked; unterminated string closes at the end;
  output text (tags stripped, entities decoded) equals the input for each case.
- [ ] Implement a single forward scan; run `npx vitest run integrations/http-client/test/highlight.test.ts`.

### Task 2: Parameters on the server

**Files:** Modify `server/types.ts`, `server/vars.ts`, `server/saved.ts`, `server/client.ts`, `server/tools.ts`,
`server/http.ts`, `server/history.ts` (search text); Test `test/http-client.test.ts`.

**Produces:** `Param { name; description?; default? }`; `SavedRequest.params?: Param[]`; `Entry.vars?: Record<string,string>`;
`templateNames(spec: RequestSpec): string[]` (vars.ts, in order, unique); `templatize(spec, name, from): { spec; count }`
(vars.ts); `cleanParams(raw): Param[]` (saved.ts); `RunInput.params?: unknown`; `/send` takes `vars` and `params`;
`/requests` POST/PUT take `params`.

- [ ] Tests (new `describe("parameters")`): `http_saved` list line shows `params: photo (required) — …; caption = ""`
  and hides names the active environment fills; defaults apply after env; call vars win; `vars: {n: 5, tags: ["a"]}`
  into `{"n": {{n}}, "tags": {{tags}}}` sends valid JSON; `http_save fromHistory + params.photo.from` replaces in url
  query, header and JSON body (escaped `/`), errors when not found; history entry and `http_history` show `vars`;
  page `/send` with `vars` + `params` defaults; `/requests` keeps `params`.
- [ ] Implement; run the file's tests.

### Task 3: The page and the card

**Files:** Modify `ui/src/HttpPage.tsx`, `ui/src/widgets.tsx`, `ui/src/styles.ts`; Create `ui/src/CodeView.tsx`
(`<Code text contentType/>` read-only, `<BodyEditor value onChange json placeholder/>`), `ui/src/Variables.tsx`.

- [ ] Response body and card body through `<Code>`; request body through `<BodyEditor>`.
- [ ] Variables tab only when `templateNames(draft)` is non-empty (a UI copy of the scan, from highlight.ts' regex):
  value (placeholder: env value, else default, else "required"), default, description; sent as `vars`/`params`,
  saved as `params`; an opened entry fills values from `entry.vars`.
- [ ] `npm run build:ui-plugins`, `npm run typecheck`; check on a throwaway hub in the browser pane.

### Task 4: Docs, locales, finish

- [ ] `ui.tab.vars`, `ui.vars.*` in en/ru; docs en/ru: highlighting line, "Parameters" section; `npm test`; commit.
