// A stand-in for api.bitbucket.org in tests: an HTTP server on 127.0.0.1 with the REST API 2.0 routes the Bitbucket
// forge uses (pull requests, their merge, a commit's statuses, Pipelines steps and their logs, which redirect to a
// storage URL as the real ones do). It checks the token, keeps its pull requests in memory and records every request.
// Commit statuses come from a plan: each read takes the next entry (the last repeats). A refused token is echoed back
// in the error, so tests can check that it never reaches anything the hub shows.

import { execFileSync } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

export interface FakeBitbucketPr {
  id: number;
  title: string;
  description: string;
  source: string;
  destination: string;
  state: "OPEN" | "MERGED" | "DECLINED";
  mergeStrategy?: string;
  closeSourceBranch?: boolean;
}

export interface FakeBitbucketStatus {
  key: string;
  name?: string;
  state: "SUCCESSFUL" | "FAILED" | "INPROGRESS" | "STOPPED";
  url?: string;
}

export interface FakeBitbucketStep {
  uuid: string;
  name: string;
  /** SUCCESSFUL, FAILED, ERROR, STOPPED… */
  result: string;
  log?: string;
}

export interface FakeBitbucketState {
  workspace: string;
  repo: string;
  /** The Authorization header's credential: a token (Bearer) or "user:secret" (Basic). */
  token: string;
  prs: FakeBitbucketPr[];
  /** A branch's head; otherwise `git rev-parse <branch>` in `origin`. */
  heads: Record<string, string>;
  origin?: string;
  statuses: FakeBitbucketStatus[][];
  statusesAt: number;
  /** By build number. */
  pipelines: Record<string, { uuid: string; steps: FakeBitbucketStep[] }>;
  requests: { method: string; path: string; authorized: boolean }[];
}

export interface FakeBitbucket {
  /** The API's base, like https://api.bitbucket.org/2.0. */
  url: string;
  state: FakeBitbucketState;
  close(): Promise<void>;
}

const json = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

async function bodyOf(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : {};
}

export async function fakeBitbucket(initial: Partial<FakeBitbucketState> = {}): Promise<FakeBitbucket> {
  const s: FakeBitbucketState = { workspace: "team", repo: "site", token: "bb-test-token", prs: [], heads: {}, statuses: [[]], statusesAt: 0, pipelines: {}, requests: [], ...initial };
  let storageBase = "";
  const head = (branch: string): string => {
    if (s.heads[branch]) return s.heads[branch];
    if (s.origin) {
      try {
        return execFileSync("git", ["rev-parse", `refs/heads/${branch}`], { cwd: s.origin, encoding: "utf8" }).trim();
      } catch {
        // no such branch
      }
    }
    return "0".repeat(40);
  };
  const prJson = (p: FakeBitbucketPr) => ({
    type: "pullrequest",
    id: p.id,
    title: p.title,
    state: p.state,
    links: { html: { href: `https://bitbucket.org/${s.workspace}/${s.repo}/pull-requests/${p.id}` } },
    // As the real API: the short hash.
    source: { branch: { name: p.source }, commit: { hash: head(p.source).slice(0, 12) } },
    destination: { branch: { name: p.destination } },
    updated_on: "2026-12-07T10:00:00.000000+00:00",
  });
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const path = decodeURIComponent(url.pathname);
    const auth = req.headers.authorization ?? "";
    const expected = s.token.includes(":") ? `Basic ${Buffer.from(s.token).toString("base64")}` : `Bearer ${s.token}`;
    s.requests.push({ method: req.method ?? "GET", path: `${path}${url.search}`, authorized: auth === expected });
    if (auth !== expected) return json(res, 401, { type: "error", error: { message: `Token is invalid or expired: ${auth.replace(/^\w+ /, "")}` } });
    const prefix = `/2.0/repositories/${s.workspace}/${s.repo}`;
    if (!path.startsWith(prefix)) return json(res, 404, { type: "error", error: { message: "Repository not found" } });
    const rest = path.slice(prefix.length);
    let m: RegExpExecArray | null;
    if (rest === "/pullrequests" && req.method === "POST") {
      const b = await bodyOf(req);
      if (s.prs.some((p) => p.source === b.source?.branch?.name && p.state === "OPEN")) return json(res, 400, { type: "error", error: { message: "There is already an open pull request from this branch" } });
      const p: FakeBitbucketPr = { id: 3 + s.prs.length, title: b.title, description: b.description, source: b.source?.branch?.name, destination: b.destination?.branch?.name, state: "OPEN" };
      s.prs.push(p);
      return json(res, 201, prJson(p));
    }
    if (rest === "/pullrequests" && req.method === "GET") {
      const branch = /source\.branch\.name\s*=\s*"([^"]+)"/.exec(url.searchParams.get("q") ?? "")?.[1];
      const states = url.searchParams.getAll("state");
      const list = s.prs.filter((p) => (!branch || p.source === branch) && (states.length ? states.includes(p.state) : p.state === "OPEN"));
      return json(res, 200, { values: list.reverse().map(prJson), pagelen: 50 });
    }
    if ((m = /^\/pullrequests\/(\d+)$/.exec(rest)) && req.method === "PUT") {
      const p = s.prs.find((x) => String(x.id) === m![1]);
      if (!p) return json(res, 404, { type: "error", error: { message: "Not found" } });
      const b = await bodyOf(req);
      if (typeof b.description === "string") p.description = b.description;
      return json(res, 200, prJson(p));
    }
    if ((m = /^\/pullrequests\/(\d+)$/.exec(rest))) {
      const p = s.prs.find((x) => String(x.id) === m![1]);
      return p ? json(res, 200, prJson(p)) : json(res, 404, { type: "error", error: { message: "Not found" } });
    }
    if ((m = /^\/pullrequests\/(\d+)\/merge$/.exec(rest)) && req.method === "POST") {
      const p = s.prs.find((x) => String(x.id) === m![1]);
      if (!p) return json(res, 404, { type: "error", error: { message: "Not found" } });
      if (p.state !== "OPEN") return json(res, 400, { type: "error", error: { message: "You can't merge a pull request that is not open" } });
      const b = await bodyOf(req);
      p.state = "MERGED";
      p.mergeStrategy = b.merge_strategy;
      p.closeSourceBranch = b.close_source_branch;
      return json(res, 200, prJson(p));
    }
    if ((m = /^\/commit\/([0-9a-f]+)\/statuses$/.exec(rest))) {
      const now = s.statuses[Math.min(s.statusesAt, s.statuses.length - 1)] ?? [];
      s.statusesAt++;
      return json(res, 200, { values: now.map((x) => ({ type: "build", ...x, commit: { hash: m![1] } })), pagelen: 100 });
    }
    if ((m = /^\/commit\/([0-9a-f]+)$/.exec(rest))) {
      const full = [...Object.values(s.heads), ...s.prs.map((p) => head(p.source))].find((h) => h.startsWith(m![1]));
      return full ? json(res, 200, { hash: full }) : json(res, 404, { type: "error", error: { message: "Commit not found" } });
    }
    if ((m = /^\/pipelines\/([^/]+)$/.exec(rest))) {
      const n = m[1];
      const p = s.pipelines[n] ? { n, ...s.pipelines[n] } : Object.entries(s.pipelines).map(([k, v]) => ({ n: k, ...v })).find((v) => v.uuid === n);
      return p ? json(res, 200, { uuid: p.uuid, build_number: Number(p.n) }) : json(res, 404, { type: "error", error: { message: "Pipeline not found" } });
    }
    if ((m = /^\/pipelines\/([^/]+)\/steps$/.exec(rest))) {
      const p = Object.values(s.pipelines).find((v) => v.uuid === m![1]);
      if (!p) return json(res, 404, { type: "error", error: { message: "Pipeline not found" } });
      return json(res, 200, { values: p.steps.map((x) => ({ uuid: x.uuid, name: x.name, state: { name: "COMPLETED", result: { name: x.result } } })) });
    }
    if ((m = /^\/pipelines\/([^/]+)\/steps\/([^/]+)\/log$/.exec(rest))) {
      res.writeHead(307, { location: `${storageBase}/storage/${m[2]}` });
      return res.end();
    }
    json(res, 404, { type: "error", error: { message: `fake bitbucket: no route ${req.method} ${rest}` } });
  });
  // Pipelines logs live in storage on another origin the API redirects to, reached without the API's credential.
  const storage = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
    s.requests.push({ method: req.method ?? "GET", path, authorized: !!req.headers.authorization });
    const step = Object.values(s.pipelines).flatMap((p) => p.steps).find((x) => x.uuid === path.slice("/storage/".length));
    res.writeHead(step ? 200 : 404, { "content-type": "text/plain" });
    res.end(step?.log ?? "");
  });
  const listen = async (srv: typeof server) => {
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    return `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  };
  const url = `${await listen(server)}/2.0`;
  storageBase = await listen(storage);
  const close = (srv: typeof server) => new Promise<void>((r) => srv.close(() => r()));
  return { url, state: s, close: async () => void (await Promise.all([close(server), close(storage)])) };
}
