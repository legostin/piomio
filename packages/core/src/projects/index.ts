// Projects: git repositories on the person's computers that agents work on in parallel, each task on its own branch
// in its own worktree. The git work runs where the repository is: in the hub's own process for the hub's computer,
// through the node's repo.* RPCs for a paired one. A project's setup commands run once in each new worktree, only
// after the person approved that exact list, and only in the sandbox (sandbox-run.ts / the node's sandbox.run).

import { existsSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, sep } from "node:path";
import type { CommitFacts, FolderCheck, Locale, MachineInfo, Project, ProjectMeta, ProjectRepo, RepoFact, ShipOptions, Task, TaskDelta, Workflow, WorkflowNode, WorkflowStage } from "@piomio/shared";
import { allRemote, newId, reposOf, nowIso, parseThinkingChoice, RpcCodes, validateWorkflow, WORKFLOW_NODE_KINDS } from "@piomio/shared";
import type { Check, MergeMethod, PullRequest, RepoInfo } from "@piomio/shared/repo-flow";
import { deleteRemoteBranch, LOG_TAIL, repoBaseMerge, repoDelta, repoDiff, repoFacts, repoHead, repoInfo, repoLog, repoMerge, repoMergeable, repoPush, repoReadFile, tail } from "@piomio/shared/repo-flow";
import { folderPreview, listFolders, type FolderList } from "@piomio/shared/folders";
import { awayRemove, awayWorktree, branchesState, initRepo, remoteUrl, repoCommit, repoDetect, repoScan, repoStatus, SCAN_MAX, worktreeAdd, worktreeCatchUp, worktreeRemove } from "@piomio/shared/repo";
import type { SandboxRunResult, SandboxRunSpec } from "@piomio/shared/sandbox-run";
import { sandboxUnavailableReason } from "@piomio/shared/sandbox-run";
import { json, type Db } from "../db.ts";
import type { EventBus } from "../bus.ts";
import { checkLocalFolder } from "../agent-folders.ts";
import { expandHome, privateDirs, within } from "../native-permissions.ts";
import { LocalizedError, t, tFor } from "../i18n.ts";
import { ProjectStore } from "./store.ts";
import { cleanForgeToken, ProjectForges } from "./forges.ts";
import { branchFor, cacheDir, cacheEnv, mirrorPath, setupHash, worktreePath } from "./worktrees.ts";
import { Overlaps } from "./overlap.ts";

export { branchFor, setupHash, worktreePath } from "./worktrees.ts";

/** How long a project's setup may run in a new worktree. */
export const SETUP_TIMEOUT_MS = 15 * 60_000;
export const MAX_PARALLEL = 10;

/** Where a setup's package managers download from (the egress proxy lets a setup reach only these). */
export const SETUP_EGRESS = [
  "registry.npmjs.org",
  "*.npmjs.org",
  "registry.yarnpkg.com",
  "repo.yarnpkg.com",
  "pypi.org",
  "files.pythonhosted.org",
  "proxy.golang.org",
  "sum.golang.org",
  "crates.io",
  "index.crates.io",
  "static.crates.io",
  "rubygems.org",
  "index.rubygems.org",
  "github.com",
  "codeload.github.com",
  "objects.githubusercontent.com",
];
const DEFAULT_PARALLEL = 3;

export interface ProjectHost {
  db: Db;
  bus: EventBus;
  dataDir: string;
  /** The hub's own computer's id. */
  here(): string;
  /** A computer by the name or id an agent or the person gave ("local" is the hub's own). */
  resolve(idOrName: string): string | undefined;
  info(id: string): MachineInfo | undefined;
  call<T>(machine: string, method: string, params: unknown, timeoutMs?: number): Promise<T>;
  /** The hub's own sandbox (tests pass a fake). */
  sandboxRun?: (spec: SandboxRunSpec) => Promise<SandboxRunResult>;
  /** The egress proxy a setup on the hub's own computer reaches package registries through. */
  proxy?: () => string | undefined;
  name?(id: string): string | undefined;
  home?: string;
  /** On a hub install.sh put on a Linux server: the root line that sets up the sandbox of its own computer. */
  sandboxSetup?: string;
  /** A paired computer's connection is open now (unset: every computer counts as reachable). */
  online?(id: string): boolean;
  /**
   * Cancels the project's unfinished tasks and resolves once their CLIs are stopped and their turns ended (the
   * runner's stopProjectTasks): their worktrees stay; archive removes them itself when asked. How many it stopped.
   */
  stopTasks?(projectId: string): Promise<number>;
  /** A repository a paired computer lets the hub's projects use (its policy's projectRepos), after the person's yes. */
  setProjectRepo?(machine: string, path: string, on: boolean): Promise<void>;
  /** A vault item's fields for the hub itself: a forge's token (projects/forges.ts), never sent to a computer. */
  vaultFields?(id: string): Record<string, string>;
}

/** Task statuses that are still at work (archiving a project stops them). */
const OPEN = new Set(["queued", "running", "paused", "waiting_approval", "waiting_input", "interrupted"]);

interface TaskRow {
  id: string;
  title: string;
  status: string;
  worktree: string | null;
  branch: string | null;
  repos: string | null;
}

/** A refused check keeps its error, so create throws the same words check shows. */
type Checked = FolderCheck & { error?: LocalizedError };

const isOld = (e: unknown) => (e as { code?: unknown })?.code === RpcCodes.MethodNotFound;

type Scanned = Awaited<ReturnType<typeof repoScan>>;

/** The repositories of a scan a project can have (one with no commit yet cannot branch). */
const usable = (sc: Scanned): ProjectRepo[] => sc.repos.filter((r) => !r.empty).map((r) => ({ path: r.path, baseBranch: r.baseBranch, remote: r.remote }));

/** `order` names each of `paths` exactly once. */
const permutation = (order: unknown, paths: string[]): order is string[] =>
  Array.isArray(order) && order.length === paths.length && new Set(order).size === order.length && order.every((x) => typeof x === "string" && paths.includes(x));

type Patch = Partial<Pick<Project, "name" | "setup" | "run" | "instructions" | "lead" | "agents" | "maxParallel" | "description" | "meta">>;

/** One command of a workflow's run node, as it went. */
export interface CommandRun {
  command: string;
  code: number;
  output: string;
  timedOut: boolean;
  violations: string[];
}

/** How long one command of a workflow's run node may take. */
export const RUN_TIMEOUT_MS = 30 * 60_000;

const str = (v: unknown, max: number): string | undefined => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);
const httpUrl = (v: unknown): string | undefined => {
  const s = str(v, 2000);
  return s && /^https?:\/\/\S+$/i.test(s) ? s : undefined;
};

/** The person's (or an agent's) project facts, only the known fields and sane sizes. */
export function cleanMeta(v: unknown): ProjectMeta {
  if (v === null || v === undefined) return {};
  if (typeof v !== "object" || Array.isArray(v)) throw bad("meta");
  const o = v as Record<string, unknown>;
  const out: ProjectMeta = {};
  const version = str(o.version, 60);
  if (version) out.version = version;
  const repoUrl = httpUrl(o.repoUrl);
  if (o.repoUrl !== undefined && o.repoUrl !== "" && !repoUrl) throw bad("meta");
  if (repoUrl) out.repoUrl = repoUrl;
  if (o.forge === "github" || o.forge === "gitlab" || o.forge === "bitbucket") out.forge = o.forge;
  const forgeToken = cleanForgeToken(o.forgeToken);
  if (forgeToken) out.forgeToken = forgeToken;
  if (o.ahead === "off" || o.ahead === "checks" || o.ahead === "all") out.ahead = o.ahead;
  // What one task may spend, in dollars; 0 or null: no budget.
  const taskUsd = Math.round(Number((o.budget as { taskUsd?: unknown } | null | undefined)?.taskUsd) * 100) / 100;
  if (Number.isFinite(taskUsd) && taskUsd > 0) out.budget = { taskUsd: Math.min(taskUsd, 1_000_000) };
  if (Array.isArray(o.stack)) out.stack = o.stack.flatMap((x) => (str(x, 40) ? [str(x, 40)!] : [])).slice(0, 20);
  if (Array.isArray(o.links)) {
    out.links = o.links.slice(0, 20).flatMap((l) => {
      const label = str((l as { label?: unknown })?.label, 80);
      const url = httpUrl((l as { url?: unknown })?.url);
      return label && url ? [{ label, url }] : [];
    });
  }
  if (o.notes && typeof o.notes === "object" && !Array.isArray(o.notes)) {
    const notes = Object.entries(o.notes as Record<string, unknown>).slice(0, 30).flatMap(([k, val]) => (str(k, 60) && str(val, 1000) ? [[str(k, 60)!, str(val, 1000)!] as const] : []));
    if (notes.length) out.notes = Object.fromEntries(notes);
  }
  if (o.keepApproval === "small" || o.keepApproval === "same" || o.keepApproval === "never") out.keepApproval = o.keepApproval;
  if (Array.isArray(o.protectedPaths)) out.protectedPaths = cleanPaths(o.protectedPaths, 30);
  for (const k of ["stack", "links", "protectedPaths"] as const) if (out[k] && !out[k]!.length) delete out[k];
  return out;
}

/** Globs relative to the project folder: trimmed, no leading "/", no ".." segment. */
function cleanPaths(v: unknown[], max: number): string[] {
  return v
    .flatMap((x) => {
      const s = str(x, 200);
      return s && !s.startsWith("/") && !s.split("/").includes("..") ? [s] : [];
    })
    .slice(0, max);
}

function cleanShip(o: Record<string, unknown>): ShipOptions {
  const m = o.method;
  return { pr: o.pr === true, waitCi: o.waitCi === true, merge: o.merge === true, ...(m === "merge" || m === "squash" || m === "rebase" ? { method: m } : {}) };
}

/** A workflow as given (by the builder, an agent, the quick model): only its known fields, the right types. */
export function cleanWorkflow(v: unknown): Workflow {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw bad("workflow");
  const o = v as Record<string, unknown>;
  if (!Array.isArray(o.stages)) throw bad("workflow");
  const node = (n: unknown): WorkflowNode => {
    if (!n || typeof n !== "object") throw bad("workflow");
    const x = n as Record<string, unknown>;
    const kind = WORKFLOW_NODE_KINDS.find((k) => k === x.kind);
    if (!kind) throw bad("workflow");
    const thinking = parseThinkingChoice(x.thinking);
    const paths = Array.isArray(x.paths) && kind !== "ship" && kind !== "gate" && kind !== "run" ? cleanPaths(x.paths, 20) : undefined;
    const commands = Array.isArray(x.commands) ? x.commands.flatMap((c) => (str(c, 2000) ? [str(c, 2000)!] : [])).slice(0, 20) : undefined;
    return {
      id: String(x.id ?? "").trim(),
      kind,
      ...(str(x.title, 80) ? { title: str(x.title, 80) } : {}),
      ...(str(x.agent, 80) ? { agent: str(x.agent, 80) } : {}),
      ...(thinking ? { thinking } : {}),
      ...(str(x.prompt, 8000) ? { prompt: str(x.prompt, 8000) } : {}),
      ...(commands?.length ? { commands } : kind === "run" ? { commands: [] } : {}),
      ...(x.allowFailure === true ? { allowFailure: true } : {}),
      ...(str(x.onFail, 40) ? { onFail: str(x.onFail, 40) } : {}),
      ...(str(x.machine, 80) ? { machine: str(x.machine, 80) } : {}),
      ...(x.workspace === "read" || x.workspace === "write" ? { workspace: x.workspace } : {}),
      ...(paths?.length ? { paths } : {}),
      ...(kind === "agent" && x.repeat === "once" ? { repeat: "once" as const } : {}),
      ...(kind === "ship" && x.ship && typeof x.ship === "object" ? { ship: cleanShip(x.ship as Record<string, unknown>) } : {}),
    };
  };
  const stages: WorkflowStage[] = o.stages.map((st) => {
    if (!st || typeof st !== "object" || !Array.isArray((st as { nodes?: unknown }).nodes)) throw bad("workflow");
    const x = st as Record<string, unknown>;
    return { id: String(x.id ?? "").trim(), ...(str(x.title, 80) ? { title: str(x.title, 80) } : {}), nodes: (x.nodes as unknown[]).map(node) };
  });
  const rounds = Number(o.maxRounds ?? 3);
  return {
    id: typeof o.id === "string" ? o.id.trim() : "",
    name: typeof o.name === "string" ? o.name.trim().slice(0, 80) : "",
    ...(str(o.description, 2000) ? { description: str(o.description, 2000) } : {}),
    stages,
    maxRounds: Number.isFinite(rounds) ? rounds : 3,
    ...(o.isDefault === true ? { isDefault: true } : {}),
    ...(str(o.template, 40) ? { template: str(o.template, 40) } : {}),
  };
}

const CYRILLIC_ID: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z", и: "i", й: "y", к: "k", л: "l", м: "m", н: "n",
  о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "h", ц: "ts", ч: "ch", ш: "sh", щ: "sch", ъ: "", ы: "y", ь: "",
  э: "e", ю: "yu", я: "ya",
};

/** A workflow's id from its name ("Classic CI" → classic-ci), unique among `taken`. */
export function workflowId(name: string, taken: string[]): string {
  const base =
    [...name.toLowerCase()]
      .map((c) => CYRILLIC_ID[c] ?? c)
      .join("")
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 28)
      .replace(/-+$/, "") || "workflow";
  if (!taken.includes(base)) return base;
  for (let i = 2; ; i++) if (!taken.includes(`${base}-${i}`)) return `${base}-${i}`;
}

/** Workflow problems in English, for an agent's tool result. */
export function problemsText(problems: ReturnType<typeof validateWorkflow>): string {
  const what: Record<string, string> = {
    noStages: "it has no stages",
    tooManyStages: "too many stages (at most {max})",
    emptyStage: "a stage has no nodes",
    tooManyNodes: "too many nodes in one stage (at most {max})",
    badId: "an id is not 1–32 of a-z, 0-9 and -",
    duplicateId: "an id is used twice",
    twoWriters: "two nodes that change files (code/agent) in one stage",
    alone: "a ship node needs a stage of its own",
    twoShips: "a workflow ships once: one ship node at most",
    machineNeedsRemote: "a node on another computer than the project's needs the repository's remote",
    needsPr: "a ship node that waits for CI needs pr: true",
    noRemote: "the repository has no remote: a ship node cannot open a PR or wait for CI (it can merge locally)",
    noCommands: "a run node has no commands",
    badOnFail: "onFail must name this or an earlier stage, or \"stop\"",
    rounds: "maxRounds must be 1–{max}",
    noName: "it has no name",
  };
  return problems
    .map((p) => {
      const where = [p.stage ? `stage ${p.stage}` : "", p.node ? `node ${p.node}` : ""].filter(Boolean).join(", ");
      const say = (what[p.key] ?? p.key).replace(/\{(\w+)\}/g, (_, k) => String(p.params?.[k] ?? ""));
      return `- ${where ? `${where}: ` : ""}${say}`;
    })
    .join("\n");
}

const bad = (field: string) => new LocalizedError("projects.bad", { field }, 400);

function cleanPatch(patch: Patch): Patch {
  const out: Patch = {};
  if (patch.name !== undefined) {
    if (typeof patch.name !== "string" || !patch.name.trim()) throw bad("name");
    out.name = patch.name.trim().slice(0, 80);
  }
  if (patch.setup !== undefined) {
    if (!Array.isArray(patch.setup) || patch.setup.length > 20 || patch.setup.some((c) => typeof c !== "string" || !c.trim() || c.length > 1000)) throw bad("setup");
    out.setup = patch.setup.map((c) => c.trim());
  }
  if (patch.run !== undefined) {
    const entries = typeof patch.run === "object" && patch.run ? Object.entries(patch.run) : null;
    if (!entries || entries.length > 20 || entries.some(([k, v]) => !/^[\w.-]{1,40}$/.test(k) || typeof v !== "string" || !v.trim() || v.length > 1000)) throw bad("run");
    out.run = Object.fromEntries(entries.map(([k, v]) => [k, (v as string).trim()]));
  }
  if (patch.instructions !== undefined) {
    if (typeof patch.instructions !== "string" || patch.instructions.length > 8000) throw bad("instructions");
    out.instructions = patch.instructions.trim();
  }
  if (patch.lead !== undefined) {
    if (typeof patch.lead !== "string") throw bad("lead");
    out.lead = patch.lead.trim();
  }
  if (patch.agents !== undefined) {
    if (!Array.isArray(patch.agents) || patch.agents.length > 50 || patch.agents.some((a) => typeof a !== "string" || !a.trim())) throw bad("agents");
    out.agents = patch.agents.map((a) => a.trim());
  }
  if (patch.maxParallel !== undefined) {
    if (!Number.isInteger(patch.maxParallel) || patch.maxParallel < 1 || patch.maxParallel > MAX_PARALLEL) throw bad("maxParallel");
    out.maxParallel = patch.maxParallel;
  }
  if (patch.description !== undefined) {
    if (typeof patch.description !== "string" || patch.description.length > 4000) throw bad("description");
    out.description = patch.description.trim();
  }
  if (patch.meta !== undefined) out.meta = cleanMeta(patch.meta);
  return out;
}

/** Repository paths' depth: the root "." first, a repository before the ones inside its folder. */
const depth = (path: string): number => (path === "." ? 0 : path.split("/").length);

/** `list` with each repository before the ones inside its folder (otherwise as given): the order worktrees and clones are made in. */
function outerFirst<T>(list: T[], path: (x: T) => string): T[] {
  return [...list].sort((a, b) => depth(path(a)) - depth(path(b)));
}

/** The other repositories' folders inside the repository at `at`, relative to it (never committed there). */
function inside(paths: string[], at: string): string[] {
  return paths.flatMap((x) => (x === at ? [] : at === "." ? [x] : x.startsWith(`${at}/`) ? [x.slice(at.length + 1)] : []));
}

export class Projects {
  private readonly h: ProjectHost;
  private readonly store: ProjectStore;
  /** Where each project's pull requests go (projects/forges.ts). */
  readonly forges: ProjectForges;
  /** Which open tasks change the same files (projects/overlap.ts). */
  readonly overlap: Overlaps = new Overlaps(this);
  /** The loose files each project of many repositories last showed at its folder (not kept across restarts). */
  private readonly looseFiles = new Map<string, string[]>();

  constructor(h: ProjectHost) {
    this.h = h;
    this.store = new ProjectStore(h.db);
    this.forges = new ProjectForges({ detect: (p) => this.detect(p), vaultFields: h.vaultFields });
  }

  get(id: string): Project | undefined {
    return this.store.get(id);
  }

  list(): Project[] {
    return this.store.list();
  }

  /** A project by its id or its name (any case). */
  find(idOrName: string): Project | undefined {
    const key = idOrName.trim().toLowerCase();
    if (!key) return undefined;
    return this.store.get(idOrName.trim()) ?? this.list().find((p) => p.name.toLowerCase() === key);
  }

  /** On the hub's own computer (a project made before the hub joined a cluster says "local"). */
  isLocal(p: Pick<Project, "machine">): boolean {
    return p.machine === "local" || p.machine === this.h.here();
  }

  private computerName(id: string): string {
    return this.h.name?.(id) ?? id;
  }

  private emit(p: Project): Project {
    this.h.bus.emit("project.updated", p);
    return p;
  }

  /**
   * What making this folder a project would make, checked (the card shows it before anything is kept): its computer,
   * the repository's root there, the base branch and whether it has a remote.
   */
  async inspect(o: { name?: string; machine?: string; path: string }): Promise<{ name: string; machine: string; root: string; baseBranch: string; remote: boolean }> {
    const machine = this.machineFor(o.machine);
    let found: { root: string; baseBranch: string; remote: boolean };
    if (this.isLocal({ machine })) {
      const folder = this.checkLocal(o.path);
      try {
        found = await repoDetect(folder);
      } catch {
        throw new LocalizedError("projects.notRepo", { path: o.path }, 400);
      }
      // The repository may start above the folder given: it has to pass the same checks.
      this.checkLocal(found.root);
    } else {
      try {
        found = await this.h.call(machine, "repo.detect", { path: o.path }, 30_000);
      } catch (e) {
        if (/not a git repository/i.test((e as Error).message)) throw new LocalizedError("projects.notRepo", { path: o.path }, 400);
        throw e;
      }
    }
    const twin = this.list().find((p) => p.machine === machine && p.path === found.root);
    if (twin) throw new LocalizedError("projects.exists", { name: twin.name }, 409);
    const name = String(o.name ?? "").trim() || basename(found.root);
    return { name: name.slice(0, 80), machine, root: found.root, baseBranch: found.baseBranch, remote: found.remote };
  }

  /** The computer a person or agent named, refused when unknown or (for projects) Windows. */
  private machineFor(asked?: string): string {
    const name = String(asked ?? "").trim() || "local";
    const machine = this.h.resolve(name);
    if (!machine) throw new LocalizedError("agents.folder.computer", { computer: name }, 400);
    // Worktrees need POSIX paths: not on Windows yet.
    const windows = this.isLocal({ machine }) ? process.platform === "win32" : /windows/i.test(this.h.info(machine)?.os ?? "");
    if (windows) throw new LocalizedError("projects.windows", { computer: this.computerName(machine) }, 400);
    return machine;
  }

  private older(machine: string): LocalizedError {
    return new LocalizedError("projects.olderComputer", { computer: this.computerName(machine) }, 409);
  }

  /**
   * The subfolders of one folder on a computer, for the person's picker (names and a "git repository" mark only; no
   * agent tool reaches this). The hub's own computer starts at the home; a paired one lists only under its home.
   */
  async folders(o: { machine?: string; path?: string }): Promise<{ machine: string; path: string; parent?: string; entries: Array<{ name: string; path: string; repo: boolean; projectId?: string }> }> {
    const machine = this.machineFor(o.machine);
    const asked = String(o.path ?? "").trim();
    let list: FolderList;
    if (this.isLocal({ machine })) {
      const home = this.h.home ?? homedir();
      const path = expandHome(asked || home, home);
      if (!isAbsolute(path)) throw new LocalizedError("agents.folder.relative", { path: asked }, 400);
      try {
        list = listFolders(path);
      } catch {
        throw new LocalizedError("agents.folder.missing", { path: asked || path }, 404);
      }
    } else {
      try {
        list = await this.h.call<FolderList>(machine, "repo.folders", asked ? { path: asked } : {}, 30_000);
      } catch (e) {
        if (isOld(e)) throw this.older(machine);
        throw e;
      }
    }
    const here = this.list().filter((p) => p.machine === machine);
    const entries = list.entries.map((e) => {
      const p = here.find((x) => x.path === e.path);
      return { ...e, ...(p ? { projectId: p.id } : {}) };
    });
    return { machine, path: list.path, ...(list.parent ? { parent: list.parent } : {}), entries };
  }

  /** What adding this folder would do, checked on its computer; nothing changes there. */
  async check(o: { machine?: string; path: string }, locale?: Locale): Promise<FolderCheck> {
    const { error, ...c } = await this.examine(o);
    // Why not, in the hub's language for the person (an agent's tool asks for English; create throws the error itself).
    return (c.kind === "refused" && error ? { ...c, reason: locale ? tFor(locale)(error.key, error.params) : t(error.key, error.params) } : c) as FolderCheck;
  }

  private async examine(o: { machine?: string; path: string }): Promise<Checked> {
    const asked = String(o.path ?? "").trim();
    const refused = (machine: string, error: LocalizedError, path = asked): Checked => ({ machine, path, name: basename(path), kind: "refused", reason: error.message, error });
    let machine: string;
    try {
      machine = this.machineFor(o.machine);
    } catch (e) {
      if (e instanceof LocalizedError && e.key === "projects.windows") return refused(String(o.machine ?? ""), e);
      throw e;
    }
    const c = this.isLocal({ machine }) ? await this.examineHere(machine, asked, refused) : await this.examineThere(machine, asked, refused);
    if (c.kind === "refused") return c;
    const root = c.kind === "repo" ? c.root : c.path;
    const p = this.list().find((x) => x.machine === machine && (within(root, x.path) || within(x.path, root)));
    return p ? { ...c, project: { id: p.id, name: p.name } } : c;
  }

  private async examineHere(machine: string, asked: string, refused: (m: string, e: LocalizedError, path?: string) => Checked): Promise<Checked> {
    const folder = checkLocalFolder(asked, { dataDir: this.h.dataDir, home: this.h.home });
    if ("error" in folder) return refused(machine, new LocalizedError(`agents.folder.${folder.code}`, folder.params, 400));
    const found = await repoDetect(folder.path).catch(() => undefined);
    const target = found?.root ?? folder.path;
    // The repository may start above the folder given: it has to pass the same checks.
    if (found) {
      const root = checkLocalFolder(found.root, { dataDir: this.h.dataDir, home: this.h.home });
      if ("error" in root) return refused(machine, new LocalizedError(`agents.folder.${root.code}`, root.params, 400), found.root);
    }
    // A repository's root or a plain folder may hold repositories of their own: one project of all of them.
    if (!found || found.root === folder.path) {
      const many = this.many(machine, folder.path, await repoScan(folder.path), refused);
      if (many) return many;
    }
    if (found && !found.empty) return { machine, path: folder.path, name: basename(target), kind: "repo", root: found.root, baseBranch: found.baseBranch };
    return { machine, path: target, name: basename(target), kind: "init", preview: await folderPreview(target) };
  }

  /** A scan's verdict: a project of many repositories, refused as too wide, or undefined (one repository, or none). */
  private many(machine: string, path: string, sc: Scanned, refused: (m: string, e: LocalizedError, path?: string) => Checked): Checked | undefined {
    if (sc.wide) return refused(machine, new LocalizedError("projects.tooWide", { max: SCAN_MAX }, 400), path);
    const repos = usable(sc);
    if (!repos.length || (repos.length === 1 && repos[0].path === ".")) return undefined;
    return { machine, path, name: basename(path), kind: "repos", repos, loose: sc.loose };
  }

  private async examineThere(machine: string, asked: string, refused: (m: string, e: LocalizedError, path?: string) => Checked): Promise<Checked> {
    let found: { root: string; baseBranch: string; empty?: boolean } | undefined;
    let outside = false;
    try {
      found = await this.h.call(machine, "repo.detect", { path: asked }, 30_000);
    } catch (e) {
      const message = (e as Error).message;
      if (/outside the allowed folders/i.test(message)) outside = true;
      else if (/does not exist/i.test(message)) return refused(machine, new LocalizedError("agents.folder.missing", { path: asked }, 400));
      else if (!/not a git repository/i.test(message)) throw e;
    }
    // A computer from before repo.scan is asked nothing more: its folders are one repository each, as before.
    if (!outside && (!found || found.root === asked)) {
      const sc = await this.h.call<Scanned>(machine, "repo.scan", { path: found?.root ?? asked }, 60_000).catch((e) => {
        if (isOld(e)) return undefined;
        throw e;
      });
      const many = Array.isArray(sc?.repos) && this.many(machine, found?.root ?? asked, sc!, refused);
      if (many) return many;
    }
    if (found && !found.empty) return { machine, path: asked, name: basename(found.root), kind: "repo", root: found.root, baseBranch: found.baseBranch };
    let pv: { files: number; bytes: number; capped: boolean; path: string; repo: boolean };
    try {
      pv = await this.h.call(machine, "repo.preview", { path: found?.root ?? asked }, 60_000);
    } catch (e) {
      if (isOld(e)) return refused(machine, this.older(machine));
      if (/outside/i.test((e as Error).message)) return refused(machine, new LocalizedError("agents.folder.wide", { path: asked }, 400));
      throw e;
    }
    const preview = { files: pv.files, bytes: pv.bytes, capped: pv.capped };
    const base = { machine, path: pv.path, name: basename(pv.path) };
    if (!outside) return { ...base, kind: "init", preview };
    // A daemon from before projectRepos cannot be asked: only its allowed folders.
    const info = this.h.info(machine);
    if (!info?.projectRepos || !this.h.setProjectRepo) return refused(machine, this.older(machine), pv.path);
    const needsAllow = { computer: machine, allowed: info.allowedDirs ?? [] };
    // Its base branch is read once the computer lets the hub in (create).
    if (pv.repo) return { ...base, kind: "repo", root: pv.path, baseBranch: "", needsAllow };
    return { ...base, kind: "init", preview, needsAllow };
  }

  /**
   * A folder made a project. A folder outside what its paired computer allows is added there first, only with
   * `allow` (the person's yes); a plain folder (or a repository without a commit) is made one, only with `init`.
   */
  async create(o: { name?: string; machine?: string; path: string; init?: boolean; allow?: boolean; agents?: string[]; repos?: string[] }): Promise<Project> {
    let c = await this.examine(o);
    if (c.kind === "refused") throw c.error!;
    if (c.project) throw new LocalizedError("projects.exists", { name: c.project.name }, 409);
    if (c.kind === "repos") return this.createMany(c, o);
    if (c.kind === "init" && !o.init && !c.needsAllow) throw new LocalizedError("projects.notRepo", { path: o.path }, 400);
    if (c.needsAllow) {
      if (!o.allow) throw new LocalizedError("projects.needsAllow", { computer: this.computerName(c.machine), path: c.path }, 400);
      await this.h.setProjectRepo!(c.machine, c.path, true);
      // Now the hub may look inside: a folder of repositories it could not scan before is a project of many, never init.
      c = await this.examine(o);
      if (c.kind === "refused") throw c.error!;
      if (c.kind === "repos") return this.createMany(c, o);
      if (c.kind === "init" && !o.init) throw new LocalizedError("projects.notRepo", { path: o.path }, 400);
    }
    if (c.kind === "init") {
      if (this.isLocal({ machine: c.machine })) await initRepo(c.path);
      else await this.h.call(c.machine, "repo.init", { path: c.path }, 120_000);
    }
    const found = await this.inspect({ ...(o.name ? { name: o.name } : {}), machine: c.machine, path: c.kind === "repo" ? c.root : c.path });
    const machine = found.machine;
    const name = found.name;
    const now = nowIso();
    const p: Project = {
      id: newId("prj_"),
      name: name.slice(0, 80),
      machine,
      path: found.root,
      baseBranch: found.baseBranch,
      remote: found.remote,
      setup: [],
      run: {},
      ...(o.agents?.length ? { agents: [...new Set(o.agents.filter(Boolean))] } : {}),
      maxParallel: DEFAULT_PARALLEL,
      createdAt: now,
      updatedAt: now,
    };
    this.store.put(p);
    return this.emit(p);
  }

  /** A folder of repositories made one project: its repositories in the order given (else the scan's). */
  private createMany(c: Extract<Checked, { kind: "repos" }>, o: { name?: string; agents?: string[]; repos?: string[] }): Project {
    const order = o.repos ?? c.repos.map((r) => r.path);
    if (!permutation(order, c.repos.map((r) => r.path))) throw new LocalizedError("projects.reposOrder", undefined, 400);
    const repos = order.map((path) => c.repos.find((r) => r.path === path)!);
    const now = nowIso();
    const p: Project = {
      id: newId("prj_"),
      name: (String(o.name ?? "").trim() || c.name).slice(0, 80),
      machine: c.machine,
      path: c.path,
      baseBranch: repos[0].baseBranch,
      remote: repos.some((r) => r.remote),
      repos,
      setup: [],
      run: {},
      ...(o.agents?.length ? { agents: [...new Set(o.agents.filter(Boolean))] } : {}),
      maxParallel: DEFAULT_PARALLEL,
      createdAt: now,
      updatedAt: now,
    };
    this.store.put(p);
    this.looseFiles.set(p.id, c.loose);
    return this.emit(p);
  }

  /** The repositories in the project's folder now, on its computer. */
  async scan(p: Project): Promise<{ repos: ProjectRepo[]; loose: string[]; unreadable?: string[] }> {
    const sc = this.isLocal(p) ? await repoScan(p.path) : await this.there<Scanned>(p, async () => ({ repos: [], loose: [] }), "repo.scan", { path: p.path }, 60_000);
    this.looseFiles.set(p.id, sc.loose);
    return { repos: usable(sc), loose: sc.loose, ...(sc.unreadable?.length ? { unreadable: sc.unreadable } : {}) };
  }

  /** The loose files the project's last scan found at its folder (a task's start scans): for the task's prompt. */
  loose(id: string): string[] | undefined {
    return this.looseFiles.get(id);
  }

  /**
   * The project's repositories in a new merge order (each named once). `switch`: a single-repository project whose
   * folder now holds several becomes a project of all of them (the person's yes; `order` names what a scan finds).
   */
  async setRepos(id: string, order: string[], o: { switch?: boolean } = {}): Promise<Project> {
    const p = this.must(id);
    let known = p.repos;
    if (o.switch) {
      known = (await this.scan(p)).repos;
      if (known.length < 2) throw new LocalizedError("projects.repos.notMany", undefined, 400);
    } else if (!known?.length) throw new LocalizedError("projects.reposOrder", undefined, 400);
    if (!permutation(order, known.map((r) => r.path))) throw new LocalizedError("projects.reposOrder", undefined, 400);
    const repos = order.map((path) => known!.find((r) => r.path === path)!);
    const next: Project = { ...p, repos, baseBranch: repos[0].baseBranch, remote: repos.some((r) => r.remote), updatedAt: nowIso() };
    this.store.put(next);
    this.forges.forget(id);
    return this.emit(next);
  }

  /**
   * The project as its folder is now (a task starting, a ship step, an agent reading it). Whether each repository has
   * a remote is read again: an origin added or taken away after the project was made counts from now on. A project of
   * many repositories: a new repository goes to the end of the order, a vanished one goes (tasks already running keep
   * theirs). A single repository never becomes many here. A computer that cannot be asked leaves the project as it was.
   */
  async refreshRepos(p: Project): Promise<Project> {
    if (!p.repos?.length) {
      const found = await this.there(p, () => repoDetect(p.path), "repo.detect", { path: p.path }, 30_000).catch(() => undefined);
      if (!found || found.remote === p.remote) return p;
      return this.saveRefreshed({ ...p, remote: found.remote, updatedAt: nowIso() });
    }
    const now = await this.scan(p).catch(() => undefined);
    if (!now?.repos.length) return p;
    // A repository whose .git is there but did not read this time (a broken HEAD, a lock) stays: only a gone one goes.
    const fresh = (r: ProjectRepo): ProjectRepo => {
      const x = now.repos.find((x) => x.path === r.path);
      return x && x.remote !== r.remote ? { ...r, remote: x.remote } : r;
    };
    const kept = p.repos.filter((r) => now.repos.some((x) => x.path === r.path) || now.unreadable?.includes(r.path));
    const added = now.repos.filter((x) => !p.repos!.some((r) => r.path === x.path));
    const removed = p.repos.filter((r) => !kept.includes(r));
    const repos = [...kept.map(fresh), ...added];
    const flipped = repos.some((r, i) => i < kept.length && r !== kept[i]);
    if (!added.length && !removed.length && !flipped) return p;
    const none = t("projects.repos.none");
    const note = added.length || removed.length ? t("projects.repos.changed", { added: added.map((r) => r.path).join(", ") || none, removed: removed.map((r) => r.path).join(", ") || none }) : undefined;
    const meta = note ? { ...p.meta, notes: { ...p.meta?.notes, repos: note } } : p.meta;
    return this.saveRefreshed({ ...p, repos, baseBranch: repos[0].baseBranch, remote: repos.some((r) => r.remote), ...(meta ? { meta } : {}), updatedAt: nowIso() });
  }

  private saveRefreshed(next: Project): Project {
    this.store.put(next);
    this.forges.forget(next.id);
    return this.emit(next);
  }

  private checkLocal(path: string): string {
    const r = checkLocalFolder(path, { dataDir: this.h.dataDir, home: this.h.home });
    if ("error" in r) throw new LocalizedError(`agents.folder.${r.code}`, r.params, 400);
    return r.path;
  }

  private must(id: string): Project {
    const p = this.store.get(id);
    if (!p) throw new LocalizedError("projects.notFound", undefined, 404);
    return p;
  }

  update(id: string, patch: Patch): Project {
    const p = { ...this.must(id), ...cleanPatch(patch), updatedAt: nowIso() };
    if (p.lead === "") delete p.lead;
    if (p.instructions === "") delete p.instructions;
    if (p.description === "") delete p.description;
    if (p.meta && !Object.keys(p.meta).length) delete p.meta;
    if (patch.meta !== undefined) this.forges.forget(id);
    this.store.put(p);
    return this.emit(p);
  }

  /** An agent may see and use the project: it is on the project's list, or the project has none (made before access). */
  canUse(p: Pick<Project, "agents">, agentId: string): boolean {
    return !p.agents?.length || p.agents.includes(agentId);
  }

  /**
   * A workflow saved whole: checked (validateWorkflow), its id kept when it names one of the project's (else made from
   * its name), and at most one default (the first saved is the default). Refused with the problems in English.
   */
  saveWorkflow(id: string, raw: unknown, o: { id?: string } = {}): Project {
    const p = this.must(id);
    const w = cleanWorkflow(raw);
    // A node's computer by its id (a name is fine to give); the project's own is no computer of its own.
    for (const n of w.stages.flatMap((s) => s.nodes)) {
      if (!n.machine) continue;
      if (!this.known(n.machine)) throw new LocalizedError("agents.folder.computer", { computer: n.machine }, 400);
      const m = this.nodeMachine(p, n.machine);
      if (m === p.machine) delete n.machine;
      else n.machine = m;
    }
    const problems = validateWorkflow(w, { remote: p.remote, allRemote: allRemote(p), machine: p.machine });
    if (problems.length) throw new LocalizedError("workflow.invalid", { problems: problemsText(problems) }, 400);
    const list = [...(p.workflows ?? [])];
    const wantId = o.id ?? w.id;
    const at = wantId ? list.findIndex((x) => x.id === wantId) : -1;
    if (o.id && at < 0) throw new LocalizedError("workflow.notFound", undefined, 404);
    w.id = at >= 0 ? list[at].id : workflowId(w.name, list.map((x) => x.id));
    if (at >= 0) list[at] = w;
    else list.push(w);
    if (w.isDefault) for (const x of list) if (x !== w) delete x.isDefault;
    if (!list.some((x) => x.isDefault)) list[0].isDefault = true;
    const next = { ...p, workflows: list.map((x) => (x.isDefault ? x : (({ isDefault: _, ...rest }) => rest)(x))), updatedAt: nowIso() };
    this.store.put(next);
    return this.emit(next);
  }

  deleteWorkflow(id: string, wid: string): Project {
    const p = this.must(id);
    const list = (p.workflows ?? []).filter((x) => x.id !== wid);
    if (list.length === (p.workflows ?? []).length) throw new LocalizedError("workflow.notFound", undefined, 404);
    if (list.length && !list.some((x) => x.isDefault)) list[0] = { ...list[0], isDefault: true };
    const next: Project = { ...p, updatedAt: nowIso() };
    if (list.length) next.workflows = list;
    else delete next.workflows;
    this.store.put(next);
    return this.emit(next);
  }

  // ----- a workflow's steps on the project's computer (projects/workflow.ts) -----

  private async there<T>(p: Project, local: () => Promise<T>, method: string, params: unknown, timeoutMs = 120_000): Promise<T> {
    if (this.isLocal(p)) return local();
    try {
      return await this.h.call<T>(p.machine, method, params, timeoutMs);
    } catch (e) {
      if (isOld(e)) throw this.older(p.machine);
      throw e;
    }
  }

  /** A run node's commands (names from Project.run become their commands), in the worktree's sandbox, in order. */
  async run(task: Pick<Task, "worktree">, p: Project, commands: string[]): Promise<CommandRun[]> {
    const list = commands.map((c) => p.run[c] ?? c);
    const worktree = task.worktree!;
    const cache = cacheDir(worktree);
    const local = this.isLocal(p);
    if (!local) return (await this.there<{ results: CommandRun[] }>(p, async () => ({ results: [] }), "repo.run", { worktree, commands: list, allowWrite: [worktree, cache], env: cacheEnv(cache), timeoutMs: RUN_TIMEOUT_MS }, list.length * (RUN_TIMEOUT_MS + 60_000))).results;
    mkdirSync(cache, { recursive: true });
    const run = this.h.sandboxRun ?? (await import("@piomio/shared/sandbox-run")).sandboxRun;
    const out: CommandRun[] = [];
    for (const command of list) {
      const r = await run({
        command,
        cwd: worktree,
        allowWrite: [worktree, cache],
        denyRead: privateDirs(this.h.home ?? homedir()),
        ...(this.h.proxy?.() ? { proxy: this.h.proxy!() } : {}),
        timeoutMs: RUN_TIMEOUT_MS,
        env: cacheEnv(cache),
      });
      out.push({ command, code: r.code, output: tail(r.output, LOG_TAIL), timedOut: r.timedOut, violations: r.violations.slice(0, 10) });
      if (r.code !== 0) break;
    }
    return out;
  }

  /** Tests and the hub's own wiring: the sandbox a run node uses on the hub's own computer. */
  useSandbox(run: ProjectHost["sandboxRun"]): void {
    this.h.sandboxRun = run;
  }

  /** The task's branch to the remote (each repository with one, for a project of many). */
  async push(task: Pick<Task, "worktree" | "branch" | "repos">, p: Project): Promise<void> {
    for (const v of this.perRepo(task, p)) {
      if (p.repos?.length && !v.r.remote) continue;
      const o = { worktree: v.task.worktree!, branch: v.task.branch! };
      await this.there(v.p, () => repoPush(o), "repo.push", o);
    }
  }

  // ----- a project of many repositories: each repository as a project of its own -----

  /**
   * A repository of the project seen as a project of its own (its folder, base, remote and forge): every git and forge
   * step works on it unchanged. A single-repository project is its own only repository.
   */
  repoView(p: Project, r: ProjectRepo): Project {
    if (!p.repos?.length) return p;
    const { forge: _forge, repoUrl: _repoUrl, ...meta } = p.meta ?? {};
    return {
      ...p,
      path: r.path === "." ? p.path : join(p.path, r.path),
      baseBranch: r.baseBranch,
      remote: r.remote,
      meta: { ...meta, ...(r.forge ? { forge: r.forge } : {}), ...(r.repoUrl ? { repoUrl: r.repoUrl } : {}) },
      repos: undefined,
    };
  }

  /**
   * The task in each of its repositories, in the project's merge order: the repository, the task with its worktree
   * there (`<workspace>/<path>`) and the repository's view. A single-repository project: the task and project as they are.
   */
  perRepo<T extends Pick<Task, "worktree" | "branch" | "repos">>(task: T, p: Project): Array<{ r: ProjectRepo; task: T; p: Project }> {
    if (!p.repos?.length) return [{ r: reposOf(p)[0], task, p }];
    // A task with a workspace but no list started while the project was a single repository: it has the root only.
    const list = task.repos ? p.repos.filter((r) => task.repos!.includes(r.path)) : task.worktree ? p.repos.filter((r) => r.path === ".") : p.repos;
    return list.map((r) => ({ r, task: { ...task, ...(task.worktree ? { worktree: r.path === "." ? task.worktree : join(task.worktree, r.path) } : {}) }, p: this.repoView(p, r) }));
  }


  /** The repositories whose task branch has commits its base has not (a single-repository project: always its one). */
  async changed(task: Pick<Task, "worktree" | "branch" | "repos">, p: Project): Promise<ProjectRepo[]> {
    if (!p.repos?.length) return reposOf(p);
    const out: ProjectRepo[] = [];
    // The hub's clone on another computer (awayView): its base is as old as the clone, the remote's is compared.
    const away = p.machine !== this.store.get(p.id)?.machine;
    for (const v of this.perRepo(task, p)) {
      const o = { worktree: v.task.worktree!, base: v.r.baseBranch, ...(away ? { upstream: true } : {}) };
      const st = await this.there(v.p, () => repoStatus(o.worktree, o.base, o.upstream ? { upstream: true } : undefined), "repo.status", o);
      if (st.ahead > 0) out.push(v.r);
    }
    return out;
  }

  /**
   * The repositories the task's work really touched: commits ahead of the base or files not committed yet. Unlike
   * changed(), a single-repository project is checked too (the end-of-task review waits only when there is work to see).
   */
  async touched(task: Pick<Task, "worktree" | "branch" | "repos">, p: Project): Promise<ProjectRepo[]> {
    const out: ProjectRepo[] = [];
    const away = p.machine !== this.store.get(p.id)?.machine;
    for (const v of this.perRepo(task, p)) {
      const o = { worktree: v.task.worktree!, base: v.r.baseBranch, ...(away ? { upstream: true } : {}) };
      const st = await this.there(v.p, () => repoStatus(o.worktree, o.base, o.upstream ? { upstream: true } : undefined), "repo.status", o);
      if (st.ahead > 0 || st.files.length > 0) out.push(v.r);
    }
    return out;
  }

  /** Where the project's pull requests live (projects/forges.ts); one not supported yet is refused in the person's words. */
  private forge(p: Project) {
    return this.forges.of(p);
  }

  async prView(task: Pick<Task, "worktree">, p: Project, pr: string | number): Promise<PullRequest | undefined> {
    const f = await this.forge(p);
    const o = { worktree: task.worktree!, pr, forge: f.kind };
    if (f.onHub || this.isLocal(p)) return f.prView(o);
    return (await this.there<{ pr: PullRequest | null }>(p, async () => ({ pr: null }), "repo.prView", o)).pr ?? undefined;
  }

  async prCreate(task: Pick<Task, "worktree" | "branch">, p: Project, o: { title: string; body: string }): Promise<PullRequest & { created: boolean }> {
    const f = await this.forge(p);
    const a = { worktree: task.worktree!, base: p.baseBranch, branch: task.branch!, title: o.title, body: o.body, forge: f.kind };
    if (f.onHub) return f.prCreate(a);
    return this.there(p, () => f.prCreate(a), "repo.prCreate", a);
  }

  /** The pull request's description becomes `body` (the pull requests of one task name each other). */
  async prEdit(task: Pick<Task, "worktree">, p: Project, pr: number, body: string): Promise<void> {
    const f = await this.forge(p);
    const o = { worktree: task.worktree!, pr, body, forge: f.kind };
    if (f.onHub) return f.prEdit(o);
    await this.there(p, () => f.prEdit(o), "repo.prEdit", o);
  }

  async prChecks(task: Pick<Task, "worktree">, p: Project, pr: number): Promise<{ checks: Check[]; none?: true }> {
    const f = await this.forge(p);
    const o = { worktree: task.worktree!, pr, forge: f.kind };
    if (f.onHub) return f.prChecks(o);
    return this.there(p, () => f.prChecks(o), "repo.prChecks", o);
  }

  async ciLog(task: Pick<Task, "worktree">, p: Project, runs: string[]): Promise<string> {
    const f = await this.forge(p);
    const o = { worktree: task.worktree!, runs, forge: f.kind };
    if (f.onHub || this.isLocal(p)) return f.ciLog(o);
    return (await this.there<{ log: string }>(p, async () => ({ log: "" }), "repo.ciLog", o, 300_000)).log;
  }

  async merge(task: Pick<Task, "worktree" | "branch">, p: Project, o: { method?: MergeMethod; pr?: number; head?: string; message?: string }): Promise<{ merged: true; commit?: string; already?: true }> {
    const f = o.pr ? await this.forge(p) : undefined;
    if (f?.onHub) return f.merge({ worktree: task.worktree!, pr: o.pr!, method: o.method ?? "squash", ...(o.head ? { head: o.head } : {}) });
    const a = { repo: p.path, worktree: task.worktree!, branch: task.branch!, base: p.baseBranch, ...o, ...(f ? { forge: f.kind } : {}) };
    return this.there(p, () => repoMerge(a), "repo.merge", a);
  }

  async deleteRemote(task: Pick<Task, "worktree" | "branch">, p: Project): Promise<void> {
    const o = { worktree: task.worktree!, branch: task.branch! };
    await this.there(p, () => deleteRemoteBranch(o), "repo.deleteRemote", o).catch(() => undefined);
  }

  async diff(task: Pick<Task, "worktree">, p: Project): Promise<{ stat: string; diff: string; head: string }> {
    const o = { worktree: task.worktree!, base: p.baseBranch };
    return this.there(p, () => repoDiff(o), "repo.diff", o);
  }

  /** The worktree of one of the task's repositories (none: the project's only one), or undefined when it has none. */
  private repoOf(task: Pick<Task, "worktree" | "repos">, p: Project, repo?: string): { worktree: string; base: string; p: Project } | undefined {
    const views = this.perRepo({ ...task, branch: undefined }, p);
    const v = repo ? views.find((x) => x.r.path === repo || x.r.path === `./${repo}`) : views.length === 1 ? views[0] : undefined;
    return v?.task.worktree ? { worktree: v.task.worktree, base: v.r.baseBranch, p: v.p } : undefined;
  }

  /** The repositories of a task as a review names them ("." for a project of one). */
  reviewRepos(task: Pick<Task, "worktree" | "repos">, p: Project): string[] {
    return this.perRepo({ ...task, branch: undefined }, p).map((v) => v.r.path);
  }

  /** A review's diff: one repository (or the only one), one file or all of it, cut at `max`. */
  async reviewDiff(task: Pick<Task, "worktree" | "repos">, p: Project, o: { repo?: string; path?: string; since?: string; max: number }): Promise<{ diff: string; truncated: boolean }> {
    const v = this.repoOf(task, p, o.repo);
    if (!v) throw new Error(`no repository ${o.repo ?? ""} in this task`.trim());
    const a = { worktree: v.worktree, base: v.base, ...(o.path ? { path: o.path } : {}), ...(o.since ? { since: o.since } : {}), max: o.max };
    const r = await this.there(v.p, () => repoDiff(a), "repo.diff", a);
    return { diff: r.diff, truncated: r.truncated ?? r.diff.endsWith("\n…") };
  }

  /** A review's commits of one repository (or the only one). */
  async commits(task: Pick<Task, "worktree" | "repos">, p: Project, o: { repo?: string }): Promise<Array<{ sha: string; subject: string; at: string }>> {
    const v = this.repoOf(task, p, o.repo);
    if (!v) throw new Error(`no repository ${o.repo ?? ""} in this task`.trim());
    const a = { worktree: v.worktree, base: v.base };
    return (await this.there(v.p, async () => ({ commits: await repoLog(a) }), "repo.log", a)).commits;
  }

  /** A review's file of one repository's worktree (or the only one's). */
  async readFile(task: Pick<Task, "worktree" | "repos">, p: Project, o: { repo?: string; path: string; max: number }): Promise<Awaited<ReturnType<typeof repoReadFile>>> {
    const v = this.repoOf(task, p, o.repo);
    if (!v) throw new Error(`no repository ${o.repo ?? ""} in this task`.trim());
    const a = { worktree: v.worktree, path: o.path, max: o.max };
    return this.there(v.p, () => repoReadFile(a), "repo.read", a);
  }

  async head(task: Pick<Task, "worktree" | "repos">, p: Project): Promise<string> {
    const heads: string[] = [];
    for (const v of this.perRepo({ ...task, branch: undefined }, p)) {
      const o = { worktree: v.task.worktree! };
      heads.push(this.isLocal(v.p) ? await repoHead(o.worktree) : (await this.there<{ head: string }>(v.p, async () => ({ head: "" }), "repo.head", o)).head);
    }
    return heads.join(",");
  }

  // ----- facts on commits (docs/superpowers/specs/2026-12-15-targeted-rework-design.md §1) -----

  /** A repository view's own call: the local function here, the node's RPC there; undefined when that computer is too old or unreachable. */
  private async maybe<T>(p: Project, local: () => Promise<T>, method: string, params: unknown): Promise<T | undefined> {
    try {
      return this.isLocal(p) ? await local() : await this.h.call<T>(p.machine, method, params, 120_000);
    } catch {
      return undefined;
    }
  }

  /** The commits the task's work stands on, per repository; undefined when any repository's computer cannot say. */
  async facts(task: Pick<Task, "worktree" | "repos">, p: Project): Promise<CommitFacts | undefined> {
    const away = p.machine !== this.store.get(p.id)?.machine;
    const out: CommitFacts = {};
    for (const v of this.perRepo({ ...task, branch: undefined }, p)) {
      if (!v.task.worktree) return undefined;
      const o = { worktree: v.task.worktree, base: v.r.baseBranch, ...(away ? { upstream: true } : {}) };
      const f = await this.maybe<RepoFact>(v.p, () => repoFacts(o), "repo.facts", o);
      if (!f?.sha) return undefined;
      out[v.r.path] = { sha: f.sha, patch: f.patch ?? "" };
    }
    return out;
  }

  /** What changed in the task's own change since `from`, paths relative to the project folder; undefined when it cannot be told. */
  async delta(task: Pick<Task, "worktree" | "repos">, p: Project, from: CommitFacts): Promise<TaskDelta | undefined> {
    const away = p.machine !== this.store.get(p.id)?.machine;
    const files: TaskDelta["files"] = [];
    for (const v of this.perRepo({ ...task, branch: undefined }, p)) {
      const was = from[v.r.path];
      if (!was || !v.task.worktree) return undefined;
      const o = { worktree: v.task.worktree, base: v.r.baseBranch, from: was.sha, ...(away ? { upstream: true } : {}) };
      const d = await this.maybe<{ files: TaskDelta["files"] }>(v.p, async () => ({ files: await repoDelta(o) }), "repo.delta", o);
      if (!d) return undefined;
      for (const f of d.files) files.push({ ...f, path: v.r.path === "." ? f.path : `${v.r.path}/${f.path}` });
    }
    return { files };
  }

  /** The base merged into the task's branch, in every repository (or one): which merged, which conflict and where. */
  async baseMerge(task: Pick<Task, "worktree" | "branch" | "repos">, p: Project, repo?: string): Promise<{ merged: string[]; conflicts: Record<string, string[]> }> {
    const out: { merged: string[]; conflicts: Record<string, string[]> } = { merged: [], conflicts: {} };
    for (const v of this.perRepo(task, p)) {
      if (repo !== undefined && v.r.path !== repo) continue;
      const o = { worktree: v.task.worktree!, base: v.r.baseBranch };
      const r = await this.there(v.p, () => repoBaseMerge(o), "repo.baseMerge", o);
      if ("conflicts" in r) out.conflicts[v.r.path] = r.conflicts;
      else if (!r.already) out.merged.push(v.r.path);
    }
    return out;
  }

  /** Whether one repository's task branch merges into its base cleanly; undefined when git there cannot tell. */
  async mergeable(task: Pick<Task, "worktree" | "branch" | "repos">, p: Project, repo: string): Promise<boolean | undefined> {
    const v = this.perRepo(task, p).find((x) => x.r.path === repo);
    if (!v || !v.task.branch) return undefined;
    const o = { repo: v.p.path, base: v.r.baseBranch, branch: v.task.branch };
    const r = await this.maybe<{ mergeable: boolean | null }>(v.p, async () => ({ mergeable: (await repoMergeable(o)) ?? null }), "repo.mergeable", o);
    return r?.mergeable ?? undefined;
  }

  /** The failing jobs of these CI runs, run again; false when the forge (or that computer) cannot. */
  async ciRerun(task: Pick<Task, "worktree">, p: Project, runs: string[]): Promise<boolean> {
    const f = await this.forge(p);
    if (!f.ciRerun) return false;
    const o = { worktree: task.worktree!, runs, forge: f.kind };
    try {
      if (f.onHub || this.isLocal(p)) {
        await f.ciRerun(o);
        return true;
      }
      return (await this.h.call<{ rerun: boolean }>(p.machine, "repo.ciRerun", o, 120_000)).rerun === true;
    } catch {
      return false;
    }
  }

  /** What the Info panel shows detected from the repository (its computer must be reachable). */
  async detect(p: Project): Promise<RepoInfo> {
    if (p.repos?.length) p = this.repoView(p, p.repos[0]);
    const o = { repo: p.path, base: p.baseBranch };
    return this.there(p, () => repoInfo(o), "repo.info", o, 30_000);
  }

  /** The person said yes to this setup list: it runs in new worktrees until the list changes. */
  approveSetup(id: string): Project {
    const p = { ...this.must(id), updatedAt: nowIso() };
    p.setupApproved = setupHash(p.setup);
    this.store.put(p);
    return this.emit(p);
  }

  setupApproved(p: Project): boolean {
    return !p.setup.length || p.setupApproved === setupHash(p.setup);
  }

  private where(task: Pick<Task, "id">, p: Project): string {
    const local = this.isLocal(p);
    const workspacesRoot = local ? undefined : this.h.info(p.machine)?.workspacesRoot;
    if (!local && !workspacesRoot) throw new LocalizedError("projects.noWorktreeRoot", { computer: this.computerName(p.machine) });
    return worktreePath({ local, dataDir: this.h.dataDir, workspacesRoot, projectId: p.id, taskId: task.id });
  }

  /**
   * A new leader sends this replica's own node the worktree we made while leading. Match the saved task and
   * project here, never a root supplied by the caller. The node checks the real paths against these exact names.
   */
  replicaWorktree(path: string): { worktree: string; cache: string; repo: string } | undefined {
    const [projectId, taskId, ...rest] = relative(join(this.h.dataDir, "worktrees"), path).split(sep);
    if (!projectId.startsWith("prj_") || !taskId?.startsWith("t_")) return undefined;
    const p = this.get(projectId);
    if (!p || p.archivedAt || !this.isLocal(p)) return undefined;
    const root = this.where({ id: taskId }, p);
    const sub = rest.join(sep);
    if (path !== join(root, sub)) return undefined;
    const task = this.h.db
      .prepare("select repos from tasks where id = ? and project_id = ? and worktree = ?")
      .get(taskId, projectId, root) as Pick<TaskRow, "repos"> | undefined;
    if (!task) return undefined;
    // A run uses the whole workspace. Git may also name a repository the task actually checked out.
    if (sub) {
      const repos = json<string[]>(task.repos, []);
      if (!Array.isArray(repos) || !repos.includes(sub) || !p.repos?.some((r) => r.path === sub)) return undefined;
    }
    const realRoot = worktreePath({ local: true, dataDir: realpathSync.native(this.h.dataDir), projectId, taskId });
    return { worktree: join(realRoot, sub), cache: cacheDir(realRoot), repo: join(p.path, sub) };
  }

  /** The task's branch from the base and its worktree, then the setup (when approved). */
  /**
   * `setupOutput` is for the agent; `setupProblem` (localized) is for the person when the project's computer cannot
   * run its setup's sandbox at all: why, and what to change there.
   */
  async prepareWorktree(task: Pick<Task, "id" | "title">, p: Project): Promise<{ worktree: string; branch: string; repos?: string[]; setupOutput?: string; setupProblem?: string }> {
    const worktree = this.where(task, p);
    const branch = branchFor(task);
    // A project of many: the root repository first (its worktree is the workspace), each one before those inside it.
    const repos = outerFirst(reposOf(p), (r) => r.path);
    const made: Array<{ repo: string; path: string }> = [];
    try {
      for (const r of repos) {
        const v = this.repoView(p, r);
        const add = { repo: v.path, path: r.path === "." ? worktree : join(worktree, r.path), branch, base: r.baseBranch };
        if (this.isLocal(p)) await worktreeAdd(add);
        else await this.h.call(p.machine, "repo.worktreeAdd", add, 120_000);
        made.push(add);
      }
    } catch (e) {
      // Halfway through a project of many: what this call made goes (worktrees and their new branches), so a retry starts clean.
      for (const a of made.reverse()) {
        const rm = { repo: a.repo, path: a.path, branch, deleteBranch: true, force: true };
        await (this.isLocal(p) ? worktreeRemove(rm) : this.h.call(p.machine, "repo.worktreeRemove", rm, 120_000)).catch(() => undefined);
      }
      if (p.repos?.length && !p.repos.some((r) => r.path === ".") && this.isLocal(p)) rmSync(worktree, { recursive: true, force: true });
      throw e;
    }
    const s = await this.setup(p, worktree);
    return { worktree, branch, ...(p.repos?.length ? { repos: repos.map((r) => r.path) } : {}), ...(s?.output ? { setupOutput: s.output } : {}), ...(s?.problem ? { setupProblem: s.problem } : {}) };
  }

  private async setup(p: Project, worktree: string): Promise<{ output: string; problem?: string } | undefined> {
    if (!p.setup.length) return undefined;
    if (!this.setupApproved(p)) return { output: "Setup not run: the person has not approved its commands yet (project_update puts them on a card)." };
    const local = this.isLocal(p);
    const cache = cacheDir(worktree);
    if (local) mkdirSync(cache, { recursive: true });
    const spec: SandboxRunSpec = {
      command: p.setup.join(" && "),
      cwd: worktree,
      allowWrite: [worktree, cache],
      denyRead: local ? privateDirs(this.h.home ?? homedir()) : [],
      ...(local && this.h.proxy?.() ? { proxy: this.h.proxy!() } : {}),
      timeoutMs: SETUP_TIMEOUT_MS,
      env: cacheEnv(cache),
    };
    let r: SandboxRunResult;
    try {
      if (local) r = await (this.h.sandboxRun ?? (await import("@piomio/shared/sandbox-run")).sandboxRun)(spec);
      else r = await this.h.call<SandboxRunResult>(p.machine, "sandbox.run", spec, SETUP_TIMEOUT_MS + 60_000);
    } catch (e) {
      const message = (e as Error).message;
      const why = sandboxUnavailableReason(message);
      if (!why) return { output: `Setup could not run: ${message}` };
      return {
        output: `Setup could not run: ${message}. The person has been told in this task's chat why and what to change on that computer; go on without the setup.`,
        problem:
          (why === "missing" || why === "namespaces") && local && this.h.sandboxSetup
            ? t("projects.sandbox.server", { name: p.name, computer: this.computerName(p.machine), command: this.h.sandboxSetup })
            : t(`projects.sandbox.${why}`, { name: p.name, computer: this.computerName(p.machine) }),
      };
    }
    const tail = r.output.length > 4000 ? `…${r.output.slice(-4000)}` : r.output;
    if (r.code === 0) return { output: `Setup done (${p.setup.join(" && ")}):\n${tail}` };
    if (r.timedOut) return { output: `Setup timed out after ${SETUP_TIMEOUT_MS / 60_000} min:\n${tail}` };
    const blocked = r.violations.length ? `\nThe sandbox blocked: ${r.violations.slice(0, 5).join("; ")}` : "";
    return { output: `Setup failed (exit ${r.code}):\n${tail}${blocked}` };
  }

  /** The task's worktree goes; its branch too when asked and merged. */
  async removeWorktree(task: Pick<Task, "projectId" | "worktree" | "branch" | "repos">, o: { deleteBranch: boolean; force?: boolean }): Promise<void> {
    if (!task.projectId || !task.worktree || !task.branch) return;
    const p = this.must(task.projectId);
    // The nested repositories' worktrees first: the root's (the workspace itself) goes last.
    for (const v of outerFirst(this.perRepo(task, p), (v) => v.r.path).reverse()) {
      const rm = { repo: v.p.path, path: v.task.worktree!, branch: task.branch, deleteBranch: o.deleteBranch, ...(o.force ? { force: true } : {}) };
      if (this.isLocal(p)) await worktreeRemove(rm);
      else await this.h.call(p.machine, "repo.worktreeRemove", rm, 120_000);
    }
    // A plain folder of repositories: its workspace is no worktree of its own.
    if (p.repos?.length && !p.repos.some((r) => r.path === ".") && this.isLocal(p)) rmSync(task.worktree, { recursive: true, force: true });
  }

  /** Commits the task's work on its branch (only `files`, when given). `at`: the project as seen on another computer (awayView). */
  async commit(task: Pick<Task, "projectId" | "worktree" | "repos">, message: string, files?: string[], at?: Project): Promise<{ commit: string; repos?: Array<{ path: string; commit: string }> } | { nothing: true }> {
    if (!task.projectId || !task.worktree) throw new LocalizedError("projects.notProjectTask", undefined, 400);
    const p = at ?? this.must(task.projectId);
    if (!p.repos?.length) {
      const c = { worktree: task.worktree, message, ...(files?.length ? { files } : {}) };
      if (this.isLocal(p)) return repoCommit(c);
      return this.h.call(p.machine, "repo.commit", c, 120_000);
    }
    // A project of many: each file goes to the repository with the longest path it is under.
    const views = this.perRepo({ ...task, branch: undefined }, p);
    const owner = (f: string) =>
      views
        .filter((v) => v.r.path === "." || f === v.r.path || f.startsWith(`${v.r.path}/`))
        .sort((a, b) => (b.r.path === "." ? 0 : b.r.path.length) - (a.r.path === "." ? 0 : a.r.path.length))[0];
    const paths = views.map((v) => v.r.path);
    const made: Array<{ path: string; commit: string }> = [];
    for (const v of views) {
      let mine: string[] | undefined;
      if (files?.length) {
        mine = files.filter((f) => owner(f) === v).map((f) => (v.r.path === "." ? f : f === v.r.path ? "." : f.slice(v.r.path.length + 1)));
        if (!mine.length) continue;
      }
      const skip = inside(paths, v.r.path);
      const c = { worktree: v.task.worktree!, message, ...(mine?.length ? { files: mine } : {}), ...(skip.length ? { exclude: skip } : {}) };
      const r: { commit: string } | { nothing: true } = this.isLocal(v.p) ? await repoCommit(c) : await this.h.call(v.p.machine, "repo.commit", c, 120_000);
      if ("commit" in r) made.push({ path: v.r.path, commit: r.commit });
    }
    return made.length ? { commit: made[made.length - 1].commit, repos: made } : { nothing: true };
  }

  // ----- a workflow node on another computer than the project's (projects/workflow.ts) -----
  // The code travels through the repository's remote: the hub keeps its own clone of the project on that computer
  // (<root>/<project>/.mirror, beside the task worktrees there) and a worktree of it per task.

  /** The computer a workflow node runs on: the one it names, else the project's (the hub's own as the project names it). */
  nodeMachine(p: Project, machine?: string): string {
    const asked = machine?.trim();
    if (!asked) return p.machine;
    const m = this.h.resolve(asked) ?? asked;
    if (this.isLocal({ machine: m })) return this.isLocal(p) ? p.machine : this.h.here();
    return m;
  }

  /** A computer the hub knows: its own, or a paired one. */
  known(machine: string): boolean {
    return this.isLocal({ machine }) || this.h.resolve(machine) !== undefined;
  }

  /** The computer can be asked now. */
  online(machine: string): boolean {
    return this.isLocal({ machine }) || (this.h.online?.(machine) ?? true);
  }

  computerOf(machine: string): string {
    return this.computerName(machine);
  }

  private awayPaths(p: Project, taskId: string, machine: string): { mirror: string; worktree: string } {
    const local = this.isLocal({ machine });
    const workspacesRoot = local ? undefined : this.h.info(machine)?.workspacesRoot;
    if (!local && !workspacesRoot) throw new LocalizedError("projects.noWorktreeRoot", { computer: this.computerName(machine) });
    const worktree = worktreePath({ local, dataDir: this.h.dataDir, workspacesRoot, projectId: p.id, taskId });
    return { worktree, mirror: mirrorPath(worktree) };
  }

  /** The project as seen on another computer: its repository there is the hub's own clone (a node's git steps go through it). */
  awayView(p: Project, machine: string): Project {
    if (machine === p.machine) return p;
    return { ...p, machine, path: this.awayPaths(p, "-", machine).mirror };
  }

  /**
   * The task's branch on another computer: the hub's own clone there (cloned once with the address of the project's
   * remote, fetched after; that computer's own git sign-in) and the task's worktree of it at the branch's remote head.
   * A new worktree gets the project's setup, as the task's first one did.
   */
  async awayPrepare(task: Pick<Task, "id" | "branch" | "repos">, p: Project, machine: string): Promise<{ worktree: string; setupOutput?: string; setupProblem?: string }> {
    const { mirror, worktree } = this.awayPaths(p, task.id, machine);
    const view: Project = { ...p, machine, path: mirror };
    let created = false;
    // Each repository: the hub's clone of it in the mirror tree (the folder's layout), its worktree in the workspace there.
    const here = this.perRepo({ ...task, worktree }, p);
    for (const v of outerFirst(here, (v) => v.r.path)) {
      const url = this.isLocal(p) ? await remoteUrl(v.p.path) : (await this.there<{ url: string }>(v.p, async () => ({ url: "" }), "repo.remoteUrl", { repo: v.p.path }, 30_000)).url;
      const o = { mirror: this.repoView(view, v.r).path, url, worktree: v.task.worktree!, branch: task.branch! };
      const r = await this.there(view, () => awayWorktree(o), "repo.away", o, 30 * 60_000);
      created ||= r.created;
    }
    const s = created ? await this.setup(view, worktree) : undefined;
    return { worktree, ...(s?.output ? { setupOutput: s.output } : {}), ...(s?.problem ? { setupProblem: s.problem } : {}) };
  }

  /** The project's own worktree of the task takes what a node on another computer pushed (fast-forward only). */
  async catchUp(task: Pick<Task, "worktree" | "branch" | "repos">, p: Project): Promise<void> {
    for (const v of this.perRepo(task, p)) {
      const o = { worktree: v.task.worktree!, branch: v.task.branch! };
      await this.there(v.p, () => worktreeCatchUp(o), "repo.catchUp", o, 10 * 60_000);
    }
  }

  /** The task's worktree on another computer goes; the hub's clone there stays for the project's next tasks. */
  async awayRemove(task: Pick<Task, "id" | "branch" | "repos">, p: Project, machine: string, worktree: string): Promise<void> {
    const view: Project = { ...p, machine, path: this.awayPaths(p, task.id, machine).mirror };
    // The nested repositories' worktrees first: the root's (the workspace itself) goes last.
    for (const v of outerFirst(this.perRepo({ ...task, worktree }, view), (v) => v.r.path).reverse()) {
      const o = { mirror: v.p.path, worktree: v.task.worktree!, branch: task.branch! };
      await this.there(view, () => awayRemove(o), "repo.awayRemove", o);
    }
    // A plain folder of repositories: its workspace there is no worktree of its own.
    if (p.repos?.length && !p.repos.some((r) => r.path === ".") && this.isLocal({ machine })) rmSync(worktree, { recursive: true, force: true });
  }

  /** A task cannot start in a project in the archive. */
  assertActive(p: Project): void {
    if (p.archivedAt) throw new LocalizedError("projects.archived", { name: p.name }, 409);
  }

  private taskRows(projectId: string): TaskRow[] {
    return this.h.db.prepare("select id, title, status, worktree, branch, repos from tasks where project_id = ?").all(projectId) as unknown as TaskRow[];
  }

  private reachable(p: Project): boolean {
    return this.isLocal(p) || (this.h.online?.(p.machine) ?? true);
  }

  /**
   * What archiving with "also delete" would take: tasks still at work, the task worktrees, the task branches that
   * still exist and how many of them hold work not merged into the base. `reachable`: the computer can be asked now.
   */
  async archiveSummary(id: string): Promise<{ atWork: number; worktrees: number; branches: number; unmerged: number; reachable: boolean }> {
    const p = this.must(id);
    const rows = this.taskRows(id);
    const named = [...new Set(rows.flatMap((r) => (r.branch ? [r.branch] : [])))];
    let reachable = this.reachable(p);
    let branches = named.length;
    let unmerged = 0;
    if (reachable && named.length) {
      try {
        const st: Array<{ exists: boolean; merged: boolean }> = [];
        // A project of many: a task's branch in each repository counts.
        for (const r of reposOf(p)) {
          const v = this.repoView(p, r);
          st.push(...(this.isLocal(p) ? await branchesState(v.path, v.baseBranch, named) : await this.h.call<typeof st>(p.machine, "repo.branches", { repo: v.path, base: v.baseBranch, branches: named }, 30_000)));
        }
        branches = st.filter((b) => b.exists).length;
        unmerged = st.filter((b) => b.exists && !b.merged).length;
      } catch {
        // The repository went away here (nothing left to count), or the computer cannot say (older or gone).
        if (this.isLocal(p)) branches = 0;
        else reachable = false;
      }
    }
    return { atWork: rows.filter((r) => OPEN.has(r.status)).length, worktrees: rows.filter((r) => r.worktree).length, branches, unmerged, reachable };
  }

  /**
   * The project leaves the list. Its unfinished tasks stop (their CLIs first). With `removeFiles`, what Piomio made
   * for it goes too: each task's worktree and its piomio/… branch, merged or not; the repository itself never.
   */
  async archive(id: string, o: { removeFiles: boolean }): Promise<Project> {
    const p = this.must(id);
    if (o.removeFiles && !(await this.archiveSummary(id)).reachable) throw new LocalizedError("projects.offline", { computer: this.computerName(p.machine) }, 409);
    // Archived first: no task starts in it while its work stops and its files go.
    const now = nowIso();
    const a = { ...p, archivedAt: p.archivedAt ?? now, updatedAt: now };
    this.store.put(a);
    this.emit(a);
    await this.h.stopTasks?.(id);
    if (o.removeFiles) {
      const left = await this.removeFiles(a);
      if (left.length) throw new LocalizedError("projects.filesLeft", { n: left.length }, 500);
    }
    return a;
  }

  restore(id: string): Project {
    const p = this.must(id);
    if (!p.archivedAt) return p;
    const { archivedAt: _archivedAt, ...rest } = p;
    const r = { ...rest, updatedAt: nowIso() };
    this.store.put(r);
    return this.emit(r);
  }

  /**
   * An archived project goes for good: what Piomio made for it first (refused while its computer that still holds
   * task worktrees is away), then the row; its tasks stay in the task history without a project. `forgetFolder`: a
   * paired computer stops letting projects use the repository.
   */
  async delete(id: string, o: { forgetFolder: boolean }): Promise<void> {
    const p = this.must(id);
    if (!p.archivedAt) throw new LocalizedError("projects.notArchived", undefined, 409);
    const reachable = this.reachable(p);
    const offline = () => new LocalizedError("projects.offline", { computer: this.computerName(p.machine) }, 409);
    const forget = o.forgetFolder && !this.isLocal(p) && (this.h.info(p.machine)?.projectRepos ?? []).includes(p.path);
    if (!reachable && (forget || this.taskRows(id).some((r) => r.worktree))) throw offline();
    // Best effort: a repository the person deleted or took back leaves nothing to keep the project for.
    if (reachable) await this.removeFiles(p);
    if (forget) await this.h.setProjectRepo!(p.machine, p.path, false);
    this.h.db.prepare("update tasks set project_id = null, worktree = null where project_id = ?").run(id);
    this.store.delete(id);
    this.h.bus.emit("project.removed", { id });
  }

  /**
   * Each task's worktree and branch, unmerged work included (the person ticked it, or deletes the project). A task copy
   * on the hub's own computer that git cannot remove (its repository gone) is deleted as a folder. What could not go.
   */
  private async removeFiles(p: Project): Promise<string[]> {
    const failed: string[] = [];
    for (const r of this.taskRows(p.id)) {
      if (!r.worktree && !r.branch) continue;
      try {
        const workspace = r.worktree ?? this.where(r, p);
        const repos = r.repos ? (JSON.parse(r.repos) as string[]) : undefined;
        for (const v of this.perRepo({ worktree: workspace, branch: undefined, repos }, p).reverse()) {
          const rm = { repo: v.p.path, path: v.task.worktree!, branch: r.branch ?? branchFor(r), deleteBranch: !!r.branch, force: true };
          if (this.isLocal(p)) await worktreeRemove(rm);
          else await this.h.call(p.machine, "repo.worktreeRemove", rm, 120_000);
        }
        if (p.repos?.length && this.isLocal(p)) rmSync(workspace, { recursive: true, force: true });
        this.h.db.prepare("update tasks set worktree = null where id = ?").run(r.id);
      } catch (e) {
        const own = this.isLocal(p) ? this.where(r, p) : undefined;
        if (own && (r.worktree ?? own) === own && !existsSync(p.path)) {
          rmSync(own, { recursive: true, force: true });
          this.h.db.prepare("update tasks set worktree = null where id = ?").run(r.id);
          continue;
        }
        failed.push(`${r.id}: ${(e as Error).message}`);
      }
    }
    return failed;
  }
}
