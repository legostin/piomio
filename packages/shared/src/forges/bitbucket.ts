// Bitbucket Cloud through its REST API 2.0, called from the hub's own process (Bitbucket has no official CLI to lean on
// a person's sign-in): pull requests, their merge, the head commit's statuses (Bitbucket Pipelines and other CI report
// there) and a failing Pipelines step's log. The credential is the person's token from the vault, resolved by the hub
// and handed in here; it never goes to a paired computer, and every error text comes back with it removed.

import type { Check, Forge, MergeMethod, PullRequest } from "./types.ts";

const API = "https://api.bitbucket.org/2.0";
const LOG_TAIL = 20_000;
const tail = (s: string, n = LOG_TAIL): string => (s.length > n ? `…${s.slice(-n)}` : s);

export interface BitbucketOptions {
  /** The repository's address (its web page or git remote): bitbucket.org/<workspace>/<repo>. */
  repoUrl?: string;
  /** An access token (Bearer), or "<user or email>:<app password or API token>" (Basic); from the vault. */
  token?: string;
  /** Tests only: a local stand-in for the API. */
  apiBase?: string;
  /** Tests only. */
  fetch?: typeof fetch;
}

/** The workspace and repository of a Bitbucket address (https://bitbucket.org/ws/repo, git@bitbucket.org:ws/repo.git). */
export function bitbucketRepoOf(url: string | undefined): { workspace: string; slug: string } | undefined {
  const m = /^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?(?:[\w.-]*\.)?bitbucket\.org[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?(?:[?#].*)?$/i.exec(url?.trim() ?? "");
  return m ? { workspace: m[1], slug: m[2] } : undefined;
}

function safeRef(name: string): string {
  if (!/^[A-Za-z0-9._/-]{1,200}$/.test(name) || name.startsWith("-") || name.includes("..")) throw new Error(`bad branch name: ${name}`);
  return name;
}

const STRATEGY: Record<MergeMethod, string> = { merge: "merge_commit", squash: "squash", rebase: "fast_forward" };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A Bitbucket forge for one repository with the person's token; runs only in the hub (`onHub`). */
export function bitbucket(o: BitbucketOptions): Forge {
  const base = (o.apiBase ?? API).replace(/\/+$/, "");
  const doFetch = o.fetch ?? fetch;
  const token = o.token?.trim() || undefined;
  const authorization = token ? (token.includes(":") ? `Basic ${Buffer.from(token).toString("base64")}` : `Bearer ${token}`) : undefined;
  // Every form of the secret that could come back in a text: the token, its secret part, the Basic header's value.
  const secrets = token ? [token, token.split(":").slice(1).join(":"), Buffer.from(token).toString("base64")].filter((s) => s.length >= 4) : [];
  const redact = (s: string): string => secrets.reduce((acc, x) => acc.split(x).join("[redacted]"), s);
  const fail = (s: string): never => {
    throw new Error(redact(s));
  };

  const repo = () => {
    const r = bitbucketRepoOf(o.repoUrl);
    if (!r) return fail(`bitbucket unavailable (repo): the project's Bitbucket repository is unknown (${o.repoUrl ? "not a bitbucket.org address" : "no repository address"})`);
    if (!authorization) return fail("bitbucket unavailable (token): no Bitbucket access token is set on the project");
    return `${base}/repositories/${encodeURIComponent(r.workspace)}/${encodeURIComponent(r.slug)}`;
  };

  /** One API call: the parsed JSON (or text), undefined for a 404 when `missing` allows it. */
  async function call(what: string, path: string, init: { method?: string; body?: unknown; text?: true; missing?: true } = {}): Promise<any> {
    const url = `${repo()}${path}`;
    let res: Response;
    try {
      res = await doFetch(url, {
        method: init.method ?? "GET",
        headers: { authorization: authorization!, accept: init.text ? "text/plain" : "application/json", ...(init.body ? { "content-type": "application/json" } : {}) },
        ...(init.body ? { body: JSON.stringify(init.body) } : {}),
        // Pipelines logs redirect to storage elsewhere; fetch drops the credential when it leaves the API's origin.
        redirect: "follow",
        signal: AbortSignal.timeout(60_000),
      });
    } catch (e) {
      return fail(`bitbucket ${what}: ${(e as Error).message}`);
    }
    const body = await res.text().catch(() => "");
    if (res.status === 404 && init.missing) return undefined;
    if (!res.ok) {
      let said = body.trim().slice(0, 500);
      try {
        const j = JSON.parse(body) as { error?: { message?: string; detail?: string } };
        said = [j.error?.message, j.error?.detail].filter(Boolean).join(": ") || said;
      } catch {
        // not JSON
      }
      if (res.status === 401 || res.status === 403) return fail(`bitbucket unavailable (auth): Bitbucket refused the token (HTTP ${res.status}): ${said}`);
      return fail(`bitbucket ${what}: HTTP ${res.status} ${said}`);
    }
    if (init.text) return body;
    try {
      return body ? JSON.parse(body) : {};
    } catch {
      return fail(`bitbucket ${what}: not JSON (${body.slice(0, 200)})`);
    }
  }

  /** The full hash of a commit the API names by its short one. */
  async function fullHash(hash: string | undefined): Promise<string | undefined> {
    if (!hash || !/^[0-9a-f]{7,64}$/.test(hash)) return undefined;
    if (hash.length >= 40) return hash;
    const c = await call("commit", `/commit/${hash}`, { missing: true });
    return typeof c?.hash === "string" ? c.hash : undefined;
  }

  async function toPr(v: any): Promise<PullRequest> {
    const state = String(v.state ?? "");
    const head = await fullHash(v.source?.commit?.hash);
    return {
      number: Number(v.id),
      url: String(v.links?.html?.href ?? ""),
      state: state === "MERGED" ? "MERGED" : state === "DECLINED" || state === "SUPERSEDED" ? "CLOSED" : "OPEN",
      ...(head ? { headRefOid: head } : {}),
      ...(state === "MERGED" && v.updated_on ? { mergedAt: String(v.updated_on) } : {}),
    };
  }

  async function prView(a: { worktree: string; pr: string | number }): Promise<PullRequest | undefined> {
    if (typeof a.pr === "number") {
      const v = await call("pull request", `/pullrequests/${a.pr}`, { missing: true });
      return v?.id !== undefined ? toPr(v) : undefined;
    }
    const q = new URLSearchParams({ q: `source.branch.name="${safeRef(a.pr)}"`, sort: "-created_on", pagelen: "20" });
    for (const s of ["OPEN", "MERGED", "DECLINED"]) q.append("state", s);
    const list = await call("pull requests", `/pullrequests?${q}`);
    const values: any[] = Array.isArray(list?.values) ? list.values : [];
    const v = values.find((x) => x.state === "OPEN") ?? values[0];
    return v ? toPr(v) : undefined;
  }

  async function prCreate(a: { worktree: string; base: string; branch: string; title: string; body: string }): Promise<PullRequest & { created: boolean }> {
    safeRef(a.base);
    safeRef(a.branch);
    const open = await prView({ worktree: a.worktree, pr: a.branch });
    if (open && open.state === "OPEN") return { ...open, created: false };
    const v = await call("create pull request", "/pullrequests", {
      method: "POST",
      body: { title: a.title.slice(0, 250), description: a.body.slice(0, 60_000), source: { branch: { name: a.branch } }, destination: { branch: { name: a.base } }, close_source_branch: false },
    });
    return { ...(await toPr(v)), created: true };
  }

  async function prChecks(a: { worktree: string; pr: number }): Promise<{ checks: Check[]; none?: true }> {
    const pr = await prView({ worktree: a.worktree, pr: a.pr });
    if (!pr) return fail(`bitbucket: no pull request #${a.pr}`);
    if (!pr.headRefOid) return { checks: [], none: true };
    const list = await call("statuses", `/commit/${pr.headRefOid}/statuses?pagelen=100`);
    const values: any[] = Array.isArray(list?.values) ? list.values : [];
    const checks = values.map((s) => {
      const state = String(s.state ?? "");
      const link = typeof s.url === "string" ? s.url : undefined;
      // A Bitbucket Pipelines result: its build number reads the failing steps' logs.
      const build = link && /bitbucket\.org\//.test(link) ? /\/results\/(\d+)/.exec(link)?.[1] : undefined;
      return {
        name: String(s.name || s.key || "check"),
        bucket: state === "SUCCESSFUL" ? "pass" : state === "FAILED" ? "fail" : state === "STOPPED" ? "cancel" : "pending",
        state,
        ...(link ? { link } : {}),
        ...(build ? { run: build } : {}),
      };
    });
    return checks.length ? { checks } : { checks, none: true };
  }

  async function ciLog(a: { worktree: string; runs: string[] }): Promise<string> {
    const parts: string[] = [];
    for (const n of a.runs.slice(0, 5)) {
      if (!/^\d{1,12}$/.test(n)) continue;
      const p = await call("pipeline", `/pipelines/${n}`, { missing: true });
      if (!p?.uuid) {
        parts.push(`== pipeline #${n} ==\n(not found)`);
        continue;
      }
      const uuid = encodeURIComponent(String(p.uuid));
      const steps = await call("pipeline steps", `/pipelines/${uuid}/steps?pagelen=100`);
      const failed = (Array.isArray(steps?.values) ? steps.values : []).filter((s: any) => ["FAILED", "ERROR"].includes(String(s.state?.result?.name ?? "")));
      for (const s of failed.slice(0, 5)) {
        const log = await call("step log", `/pipelines/${uuid}/steps/${encodeURIComponent(String(s.uuid))}/log`, { text: true, missing: true });
        parts.push(`== pipeline #${n}, step ${String(s.name ?? s.uuid)} ==\n${tail(String(log ?? "").replace(/\u001b\[[0-9;]*[A-Za-z]/g, ""), 10_000).trim()}`);
      }
    }
    return redact(tail(parts.join("\n\n")));
  }

  async function merge(a: { worktree: string; pr: number; method: MergeMethod; head?: string }): Promise<{ merged: true; already?: true }> {
    const now = await prView({ worktree: a.worktree, pr: a.pr });
    if (!now) return fail(`bitbucket: no pull request #${a.pr}`);
    if (now.state === "MERGED") return { merged: true, already: true };
    if (now.state === "CLOSED") return fail(`pull request #${a.pr} is declined`);
    // Bitbucket's merge takes no expected head: check it here, so only the commit that passed goes in.
    if (a.head && now.headRefOid && now.headRefOid !== a.head) return fail(`pull request #${a.pr}: its branch moved since its checks passed (${now.headRefOid.slice(0, 12)}, not ${a.head.slice(0, 12)})`);
    const v = await call("merge", `/pullrequests/${a.pr}/merge`, { method: "POST", body: { type: "pullrequest", merge_strategy: STRATEGY[a.method] ?? "squash", close_source_branch: false } });
    if (v?.state === "MERGED") return { merged: true };
    // Merged in the background (202): it counts once the pull request says so.
    for (let i = 0; i < 10; i++) {
      if ((await prView({ worktree: a.worktree, pr: a.pr }))?.state === "MERGED") return { merged: true };
      await sleep(3000);
    }
    return fail(`bitbucket merge: pull request #${a.pr} is not merged yet`);
  }

  async function prEdit(a: { worktree: string; pr: number; body: string }): Promise<void> {
    await call("edit pull request", `/pullrequests/${Number(a.pr)}`, { method: "PUT", body: { description: a.body.slice(0, 60_000) } });
  }

  return { kind: "bitbucket", onHub: true, prView, prCreate, prChecks, ciLog, merge, prEdit };
}
