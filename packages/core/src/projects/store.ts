// The projects table: rows to Project and back.

import type { Project } from "@piomio/shared";
import type { Db } from "../db.ts";

interface Row {
  id: string;
  name: string;
  machine: string;
  path: string;
  base_branch: string;
  remote: number;
  setup: string;
  setup_approved: string | null;
  run: string;
  instructions: string | null;
  lead: string | null;
  agents: string | null;
  max_parallel: number;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
  workflows: string | null;
  description: string | null;
  meta: string | null;
  repos: string | null;
}

function json<T>(s: string | null, fallback: T): T {
  if (!s) return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
}

const toProject = (r: Row): Project => ({
  id: r.id,
  name: r.name,
  machine: r.machine,
  path: r.path,
  baseBranch: r.base_branch,
  remote: !!r.remote,
  setup: json<string[]>(r.setup, []),
  ...(r.setup_approved ? { setupApproved: r.setup_approved } : {}),
  run: json<Record<string, string>>(r.run, {}),
  ...(r.instructions ? { instructions: r.instructions } : {}),
  ...(r.lead ? { lead: r.lead } : {}),
  ...(r.agents ? { agents: json<string[]>(r.agents, []) } : {}),
  maxParallel: r.max_parallel,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  ...(r.archived_at ? { archivedAt: r.archived_at } : {}),
  ...(r.description ? { description: r.description } : {}),
  ...(r.meta ? { meta: json<NonNullable<Project["meta"]>>(r.meta, {}) } : {}),
  ...(r.workflows ? { workflows: json<NonNullable<Project["workflows"]>>(r.workflows, []) } : {}),
  ...(r.repos ? { repos: json<NonNullable<Project["repos"]>>(r.repos, []) } : {}),
});

export class ProjectStore {
  private readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  get(id: string): Project | undefined {
    const r = this.db.prepare("select * from projects where id = ?").get(id) as Row | undefined;
    return r ? toProject(r) : undefined;
  }

  list(): Project[] {
    return (this.db.prepare("select * from projects order by created_at").all() as unknown as Row[]).map(toProject);
  }

  put(p: Project): void {
    this.db
      .prepare(
        `insert into projects(id, name, machine, path, base_branch, remote, setup, setup_approved, run, instructions, lead, agents, max_parallel, created_at, updated_at, archived_at, workflows, description, meta, repos)
         values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         on conflict(id) do update set name = excluded.name, machine = excluded.machine, path = excluded.path,
           base_branch = excluded.base_branch, remote = excluded.remote, setup = excluded.setup,
           setup_approved = excluded.setup_approved, run = excluded.run, instructions = excluded.instructions,
           lead = excluded.lead, agents = excluded.agents, max_parallel = excluded.max_parallel, updated_at = excluded.updated_at,
           archived_at = excluded.archived_at, workflows = excluded.workflows, description = excluded.description, meta = excluded.meta, repos = excluded.repos`,
      )
      .run(
        p.id,
        p.name,
        p.machine,
        p.path,
        p.baseBranch,
        p.remote ? 1 : 0,
        JSON.stringify(p.setup),
        p.setupApproved ?? null,
        JSON.stringify(p.run),
        p.instructions ?? null,
        p.lead ?? null,
        p.agents ? JSON.stringify(p.agents) : null,
        p.maxParallel,
        p.createdAt,
        p.updatedAt,
        p.archivedAt ?? null,
        p.workflows ? JSON.stringify(p.workflows) : null,
        p.description ?? null,
        p.meta && Object.keys(p.meta).length ? JSON.stringify(p.meta) : null,
        p.repos?.length ? JSON.stringify(p.repos) : null,
      );
  }

  delete(id: string): void {
    this.db.prepare("delete from projects where id = ?").run(id);
  }
}
