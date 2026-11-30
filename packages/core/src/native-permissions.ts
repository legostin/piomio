// What a CLI brain's own tools may do without asking: Claude Code's Read/Write/Edit/Bash/…, Codex's commands and
// file changes, Kimi Code's tools (which have no sandbox around them). The brains run them in their own processes, outside the hub's tool gateway; the CLI asks the hub here
// (Claude Code through its permission prompt tool, Codex through its approval requests: tools/native-permission.ts).
// Inside the agent's own folder (and the temp folders, and the CLI's own folder for the session's saved tool output)
// they just work, and so does a command that runs inside the sandbox; the agent's other folders (its earlier tasks
// and dialogs) it may read. Reading or writing elsewhere in the person's home, any command outside the sandbox but
// one that reports how the computer is doing, network from a command, and anything unknown wait for a yes: auto mode's
// (policy/auto.ts) or the person's on an approval card, like an external action. Outside the home (system files,
// tools) reading is fine. The person's credentials and the hub's own data (conversations, the vault, other agents'
// folders) are never theirs to read, and a command that names them is refused.
import { absolutePath, realPath } from "@piomio/shared/agent-workspaces";
import { existsSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, normalize, relative, resolve, sep } from "node:path";
import { commandParts, deniedBehindPattern, deniedPathIn, longOption, readOnlyCommand, type ShellEnv } from "./policy/commands.ts";

export type NativeAction =
  | { kind: "read"; tool: string; path: string }
  | { kind: "write"; tool: string; path: string }
  /**
   * A shell command that needs a look: one the CLI wants to run outside its sandbox, or (`sandboxed`) one that stays
   * inside it but can reach the network. Only the second may pass for "only reads": the sandbox is what keeps it there.
   * `cwdKnown`: the CLI said where the command runs (Codex does); otherwise `cwd` is only where the session started.
   */
  | { kind: "command"; tool: string; command: string; cwd?: string; reason?: string; network?: string; sandboxed?: boolean; cwdKnown?: boolean }
  /**
   * A shell command that runs inside the sandbox: no network, writes only in the agent's folders and temp, the
   * person's credentials unreadable. Claude Code still asks about some (paths outside its folder); they need no yes.
   */
  | { kind: "sandboxed"; tool: string; command: string }
  | { kind: "fetch"; tool: string; url?: string }
  | { kind: "free"; tool: string }
  | { kind: "other"; tool: string; input: unknown };

export interface NativeScope {
  /** The agent's own folder for this session. */
  workspace: string;
  /** More folders it may read and write in (temp folders are always in). */
  roots?: string[];
  /** Folders it may read but not write: its agent's whole folder, folders the person or auto mode opened this session. */
  readRoots?: string[];
  /**
   * Of those, the ones the person put on the agent's list for reading (agent-folders.ts). The agent cannot write there,
   * so a command outside the sandbox that only reads and stays in them needs no yes (staysIn).
   */
  readOnly?: string[];
  /** Folders no tool of the brain may read or write, whatever the person says (see `confinement`). */
  denied?: string[];
  /**
   * The agent's own dialog and task folders, from the hub's records (agent-workspaces.ts): it reads them, and the hub's
   * data rule does not refuse a write there, but a write is not its session's own (the caller decides it).
   */
  owned?: string[];
  home?: string;
}

export interface NativeDecision {
  decision: "allow" | "ask" | "deny";
  /** English, for the audit log. */
  reason: string;
}

/** Tools with no reach of their own: planning, subagents (which ask again), skills, deferred tool lookup. */
const FREE = new Set(["TodoWrite", "Task", "Agent", "Skill", "ToolSearch", "ExitPlanMode", "EnterPlanMode", "KillShell", "BashOutput", "TaskOutput", "TaskStop"]);
/**
 * The web through the CLI: outside content, which taints the session (runner.ts). Allowed here; after outside content
 * native_permission checks the address a fetch opens, which could carry data out (policy/egress.ts).
 */
const FETCH = new Set(["WebFetch", "WebSearch"]);
const READ = new Set(["Read", "Glob", "Grep", "LS", "NotebookRead"]);
const WRITE = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);

const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v : undefined);

/** A Claude Code tool call as an action. A task's networked Bash needs command review even inside its sandbox. */
export function classifyClaudeTool(tool: string, input: unknown, cwd: string, reviewSandboxed = false): NativeAction {
  const i = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const at = (p: string | undefined) => (p ? absolutePath(expandHome(p), cwd) : cwd);
  if (FREE.has(tool)) return { kind: "free", tool };
  if (FETCH.has(tool)) return { kind: "fetch", tool, url: str(i.url) };
  if (READ.has(tool)) return { kind: "read", tool, path: at(str(i.file_path) ?? str(i.notebook_path) ?? str(i.path)) };
  if (WRITE.has(tool)) return { kind: "write", tool, path: at(str(i.file_path) ?? str(i.notebook_path)) };
  if (tool === "Bash") {
    if (i.dangerouslyDisableSandbox !== true && !reviewSandboxed) return { kind: "sandboxed", tool, command: str(i.command) ?? "" };
    return { kind: "command", tool, command: str(i.command) ?? "", cwd, reason: str(i.description), ...(i.dangerouslyDisableSandbox !== true ? { sandboxed: true } : {}) };
  }
  return { kind: "other", tool, input };
}

/** Kimi Code's tools with no reach of their own (planning, subagents that ask again, skills, its goals). */
const KIMI_FREE = new Set(["Agent", "AgentSwarm", "Skill", "SetTodoList", "TodoList", "TaskList", "TaskOutput", "TaskStop", "WaitFor", "ExitPlanMode", "Think", "select_tools", "NotifyUser", "CreateGoal", "GetGoal", "SetGoalBudget", "UpdateGoal"]);

/**
 * A Kimi Code tool call (asked as "kimi.<tool>") as an action. Kimi runs commands with no sandbox around them, so
 * Bash is a command outside one; its file tools name the file `path`.
 */
export function classifyKimiTool(tool: string, input: unknown, cwd: string): NativeAction {
  const i = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const at = (p: string | undefined) => (p ? absolutePath(expandHome(p), cwd) : cwd);
  const file = str(i.path) ?? str(i.file_path);
  if (KIMI_FREE.has(tool)) return { kind: "free", tool };
  if (tool === "Bash") return { kind: "command", tool, command: str(i.command) ?? "", cwd, reason: str(i.description) };
  if (tool === "Write" || tool === "Edit") return { kind: "write", tool, path: at(file) };
  if (tool === "Read" || tool === "Glob" || tool === "Grep" || tool === "ReadMediaFile") return { kind: "read", tool, path: at(file) };
  if (tool === "FetchURL" || tool === "WebSearch") return { kind: "fetch", tool, url: str(i.url) };
  return { kind: "other", tool, input };
}

export function expandHome(p: string, home = homedir()): string {
  return p === "~" ? home : p.startsWith("~/") ? `${home}${sep}${p.slice(2)}` : p;
}

/** `p` is `dir` or inside it. */
export function within(p: string, dir: string): boolean {
  const rel = relative(normalize(dir), normalize(p));
  return rel === "" || (!!rel && !rel.startsWith("..") && !isAbsolute(rel));
}

/**
 * Claude Code's own folder for a session started in `workspace` (~/.claude/projects/<the path, non-alphanumerics as
 * "-">): it keeps the session's long tool outputs there and reads them back, which is the agent's own work.
 */
export function claudeProjectDir(workspace: string, home = homedir()): string {
  return join(home, ".claude", "projects", resolve(workspace).replace(/[^A-Za-z0-9]/g, "-"));
}

/** One program with its arguments: no `;`, `&&`, `|`, redirection, substitution or second line. */
export function simpleCommand(command: string): boolean {
  return !!command.trim() && !/[;&|`$<>\n\\]|\(\s*\)/.test(command);
}

/** Programs whose first argument is what runs: the rule is for that script. */
const INTERPRETERS = new Set(["python", "python3", "node", "bash", "sh", "zsh", "ruby", "perl", "deno", "bun", "npx", "uv", "uvx"]);

/**
 * What an "always allow" from a command's card covers: the same program and subcommand ("git push *" for
 * "git push origin main"; "python3 make.py *" for a script), for simple commands only (simpleCommand); code given
 * inline (-c, -e) or a script with several commands stays this exact command. The rule matches the command with a
 * space after it (native-permission.ts), so "git push" alone is covered too.
 */
export function commandRule(command: string): { op: "eq" | "glob"; value: string } {
  const words = command.trim().split(/\s+/);
  const exact = { op: "eq" as const, value: command };
  if (!simpleCommand(command) || !/^[\w./-]+$/.test(words[0]) || words[0].includes("=")) return exact;
  const program = words[0].split("/").pop()!;
  if (INTERPRETERS.has(program)) {
    if (!words[1] || words[1].startsWith("-")) return exact;
    return { op: "glob", value: `${words[0]} ${words[1]} *` };
  }
  const sub = words[1] && /^[a-z][\w-]*$/.test(words[1]) ? ` ${words[1]}` : "";
  return { op: "glob", value: `${words[0]}${sub} *` };
}

/** Where a path really is (realPath); as written when that cannot be told (a dangling link, no permission). */
export function realOr(p: string): string {
  try {
    return realPath(p);
  } catch {
    return resolve(p);
  }
}

/**
 * Whether `p` lies in one of the `deny` folders that `open` does not open. Only a folder strictly inside a denied one
 * opens that part of it (the agent's folders sit inside the hub's data); a folder that holds a denied one (say a folder
 * the person opened) never opens it.
 */
function deniedIn(p: string, deny: string[], open: string[]): boolean {
  return deny.some((x) => within(p, x) && !open.some((d) => within(p, d) && within(d, x) && !within(x, d)));
}

/** The same for a path a command names (deniedPathIn): letter case does not count, and only an open folder opens. */
function openIn(deny: string[], open: string[]): (path: string) => boolean {
  const [dl, ol] = [deny, open].map((xs) => xs.map((x) => x.toLowerCase()));
  return (path) => ol.some((d) => within(path.toLowerCase(), d)) && !deniedIn(path.toLowerCase(), dl, ol);
}

/** Real folders also as written through each of `via` that is a link or lies behind one (the hub's data behind a link). */
function spelledThrough(dirs: string[], via: string[]): string[] {
  const links = via.map((x) => [resolve(x), realOr(x)] as const).filter(([s, r]) => s !== r);
  return [...dirs, ...dirs.flatMap((d) => links.filter(([, r]) => within(d, r)).map(([s, r]) => join(s, relative(r, d))))];
}

/** The temp folders a command may use (macOS keeps them under /private). */
function temps(): string[] {
  const t = tmpdir();
  return [t, "/tmp", "/private/tmp", "/var/folders", "/private/var/folders"].filter((d, n, all) => all.indexOf(d) === n);
}

export function decideNative(a: NativeAction, scope: NativeScope): NativeDecision {
  // These tools do not inspect local paths. Do not let an unavailable filesystem change their policy.
  if (a.kind === "free") return { decision: "allow", reason: "no reach of its own" };
  if (a.kind === "sandboxed") return { decision: "allow", reason: "runs inside the sandbox" };
  if (a.kind === "fetch") return { decision: "allow", reason: "the web, through the hub's egress rules" };
  if (a.kind === "other") return { decision: "ask", reason: `an unknown tool (${a.tool})` };
  const original = scope;
  // The agent's own dialog and task folders come as real paths: as written, they may go through the hub's data's link.
  const originalExempt = [scope.workspace, ...(scope.roots ?? []), ...spelledThrough(scope.owned ?? [], scope.denied ?? [])];
  const originalExemptRead = [...originalExempt, ...(scope.readRoots ?? [])];
  if (a.kind === "read" || a.kind === "write") {
    if (deniedIn(a.path, scope.denied ?? [], a.kind === "read" ? originalExemptRead : originalExempt)) {
      return { decision: "deny", reason: "the person's credentials or the hub's own data" };
    }
  }
  let own: string[];
  let home: string;
  try {
    home = realPath(scope.home ?? homedir());
    own = [scope.workspace, claudeProjectDir(scope.workspace, scope.home), ...(scope.roots ?? []), ...temps()].map(realPath);
    scope = {
      ...scope,
      workspace: realPath(scope.workspace),
      roots: scope.roots?.map(realPath),
      readRoots: scope.readRoots?.map(realPath),
      // One the hub cannot resolve only opens less.
      owned: scope.owned?.flatMap((p) => { try { return [realPath(p)]; } catch { return []; } }),
      readOnly: scope.readOnly?.flatMap((p) => { try { return [realPath(p)]; } catch { return []; } }),
      denied: scope.denied?.map(realPath),
    };
  } catch { return { decision: "deny", reason: "cannot resolve the real permission roots" }; }
  if (a.kind === "read" || a.kind === "write") {
    try { a = { ...a, path: realPath(a.path) }; }
    catch { return { decision: "deny", reason: "cannot resolve the real file path" }; }
  }
  const mine = (p: string) => own.some((d) => within(p, d));
  const readable = (p: string) => [...(scope.readRoots ?? []), ...(scope.owned ?? [])].some((d) => within(p, d));
  // Only the agent's own folders open a denied one (the hub's data may well sit in a temp folder); folders the person
  // opened only for reading (deniedIn: never one that holds the hub's data or credentials).
  const exempt = [scope.workspace, ...(scope.roots ?? []), ...(scope.owned ?? [])];
  const exemptRead = [...exempt, ...(scope.readRoots ?? [])];
  const denied = (p: string, open: string[]) => deniedIn(p, scope.denied ?? [], open);
  if (a.kind === "read" && denied(a.path, exemptRead)) return { decision: "deny", reason: "the person's credentials or the hub's own data" };
  if (a.kind === "write" && denied(a.path, exempt)) return { decision: "deny", reason: "the person's credentials or the hub's own data" };
  switch (a.kind) {
    case "read":
      if (mine(a.path) || readable(a.path)) return { decision: "allow", reason: "inside the agent's folder" };
      // System files and tools are fine to read; the person's home is theirs.
      if (!within(a.path, home)) return { decision: "allow", reason: "outside the person's home" };
      return { decision: "ask", reason: "reads the person's files outside the agent's folder" };
    case "write":
      if (mine(a.path)) return { decision: "allow", reason: "inside the agent's folder" };
      return { decision: "ask", reason: "writes outside the agent's folder" };
    case "command": {
      const env = { home: original.home ?? homedir(), tmp: tmpdir() };
      // Retain the lexical check for complex command words that cannot be resolved as paths.
      if (deniedPathIn(a.command, original.denied ?? [], openIn(original.denied ?? [], originalExemptRead), env)) return { decision: "deny", reason: "names the person's credentials or the hub's own data" };
      if (deniedPathIn(a.command, scope.denied ?? [], openIn(scope.denied ?? [], exemptRead), env)) return { decision: "deny", reason: "names the person's credentials or the hub's own data" };
      // Each word as the path it would be from where the line stands, a `cd` earlier in it included: as written (also
      // behind a pattern the shell expands), and where it really is.
      let from = a.cwd ?? original.workspace;
      for (const [name, ...args] of commandParts(a.command, env) ?? []) {
        for (const word of [name, ...args]) {
          if (word.startsWith("-")) continue;
          let at: string;
          try {
            at = absolutePath(expandHome(word, env.home), from);
          } catch { continue; }
          // `link/..` is the folder above what the link points at: only the real path knows where that is.
          try {
            if (denied(realPath(at), exemptRead)) return { decision: "deny", reason: "a file path resolves into the person's credentials or the hub's data" };
          } catch { /* Complex or absent paths stay subject to the usual review. */ }
          const written = resolve(at);
          if (deniedIn(written, original.denied ?? [], originalExemptRead) || deniedIn(written, scope.denied ?? [], exemptRead)) return { decision: "deny", reason: "a file path leads into the person's credentials or the hub's data" };
          if (deniedBehindPattern(written, original.denied ?? [], openIn(original.denied ?? [], originalExemptRead)) || deniedBehindPattern(written, scope.denied ?? [], openIn(scope.denied ?? [], exemptRead))) return { decision: "deny", reason: "a pattern reaches the person's credentials or the hub's data" };
        }
        const to = name === "cd" ? args.find((x) => !x.startsWith("-")) : undefined;
        if (to) from = absolutePath(expandHome(to, env.home), from);
      }
      if (!a.network && systemStatusOnly(a.command)) return { decision: "allow", reason: "only reads how the computer is doing" };
      // Outside the sandbox nothing holds a "reading" command to what its words say: where the shell stands, what a
      // pattern expands to, a link in its folder, a repository's own settings. Inside it the sandbox does.
      if (!a.network && a.sandboxed && readOnlyCommand(a.command, env)) return { decision: "allow", reason: "only reads, inside the sandbox" };
      // The one place it holds outside the sandbox: folders the person opened for reading only, where the agent could
      // not have left a link or a repository's settings. One that lies inside something it writes is not such a place.
      const writable = [...own, ...(scope.owned ?? [])];
      const quiet = (scope.readOnly ?? []).filter((d) => !writable.some((w) => within(d, w)));
      if (!a.network && quiet.length && readOnlyCommand(a.command, env) && staysIn(a.command, env, a.cwdKnown ? a.cwd : undefined, quiet)) {
        return { decision: "allow", reason: "only reads, in a folder the person opened for reading" };
      }
      return { decision: "ask", reason: a.network ? `a command reaching ${a.network}` : "a command outside the sandbox" };
    }
  }
}

/** Reading that is not in the line's words: links followed down a folder, files a program names itself, scratch files. */
function readsBeyondItsWords(name: string, args: string[]): boolean {
  const short = (letters: RegExp) => args.some((x) => /^-[A-Za-z]/.test(x) && letters.test(x.slice(1)));
  switch (name) {
    case "grep":
    case "egrep":
    case "fgrep":
      return short(/[RSO]/) || args.some((x) => longOption(x, ["dereference-recursive"]));
    case "rg":
      return short(/L/) || args.some((x) => longOption(x, ["follow"]));
    case "diff":
      return short(/r/) || args.some((x) => longOption(x, ["recursive"]));
    // A jq program loads modules and data files by name, from a search path of its own choosing.
    case "jq":
      return args.some((x) => /\b(?:import|include)\b/.test(x));
    // -T is where sort writes its scratch files.
    case "sort":
      return short(/T/) || args.some((x) => longOption(x, ["temporary-directory"]));
    default:
      return false;
  }
}

/**
 * Whether a line that only reads (readOnlyCommand) stays in `folders` (real paths): every path it names, as a word, an
 * option's value or a `cd`, is really there, links followed. `start`: where its shell stands, when that is known; a
 * relative path with no known place, a pattern for the shell to expand, or reading that is not in the words (links
 * followed down a folder) is not staying. git works on the repository where it stands, so it needs a place.
 */
export function staysIn(command: string, env: ShellEnv, start: string | undefined, folders: string[]): boolean {
  const parts = commandParts(command, env);
  if (!parts || !folders.length) return false;
  /** The real path a word names from `from`, when it is in the folders. */
  const place = (word: string, from: string | undefined): string | undefined => {
    if (/[*?[]/.test(word)) return undefined;
    const p = expandHome(word, env.home);
    if (!isAbsolute(p) && from === undefined) return undefined;
    try {
      const real = realPath(absolutePath(p, from));
      return folders.some((d) => within(real, d)) ? real : undefined;
    } catch {
      return undefined;
    }
  };
  // A known place outside the folders is no place for a relative path, but a full one may still lie in them.
  let from = start === undefined ? undefined : place(start, undefined);
  for (const [name, ...args] of parts) {
    if (name === "cd") {
      const to = args.length === 1 && !args[0].startsWith("-") ? place(args[0], from) : undefined;
      if (!to) return false;
      from = to;
      continue;
    }
    if (readsBeyondItsWords(name, args)) return false;
    let base = from;
    if (name === "git") {
      const c = args.indexOf("-C");
      if (c >= 0) base = args[c + 1] === undefined ? undefined : place(args[c + 1], from);
      if (base === undefined) return false;
    }
    for (const arg of args) {
      let word: string | undefined = arg;
      if (arg.startsWith("-")) {
        // An option's value may be a file: `--from-file=x`, `-fx`. Bare letters after a short option are flags, unless
        // the place is known and they could be a name in it.
        const eq = arg.indexOf("=");
        word = eq >= 0 ? arg.slice(eq + 1) : !arg.startsWith("--") && arg.length > 2 ? arg.slice(2) : undefined;
        if (word !== undefined && eq < 0 && base === undefined && !/[/~.]/.test(word)) word = undefined;
      }
      if (word && !place(word, base)) return false;
    }
  }
  return true;
}

/**
 * Commands that only report how the computer is doing (processes, memory, CPU, disks, the system's version), and
 * filters over their output. The sandbox may refuse them (process lists), and the person should not have to say yes
 * to "how loaded is my Mac". Anything else, a redirection or substitution, a path, or a flag that shows other
 * processes' environment or writes, is not one: it asks.
 */
const STATUS: Record<string, (args: string[]) => boolean> = {
  // `-E` (and `-e` in legacy mode, `e` BSD-style) shows each process's environment, secrets included; `-M`/`-N` read another kernel's memory.
  ps: (args) => !args.some((x) => /^-?[A-Za-z]*[eEMN][A-Za-z]*$/.test(x)),
  sysctl: (args) => !args.some((x) => x.includes("=") || /^-[A-Za-z]*[wf]/.test(x)),
  top: (args) => args.some((x) => /^-[A-Za-z]*l/.test(x)),
  pmset: (args) => args[0] === "-g",
  memory_pressure: (args) => args.every((x) => x === "-Q"),
  df: () => true,
  vm_stat: numbersOrFlags,
  iostat: numbersOrFlags,
  uptime: none,
  sw_vers: numbersOrFlags,
  uname: numbersOrFlags,
  hostname: (args) => args.every((x) => x.startsWith("-")),
  whoami: none,
  nproc: none,
  date: (args) => args.every((x) => (x.startsWith("+") || x.startsWith("-")) && x !== "-s" && !x.startsWith("-f")),
  echo: () => true,
  printf: () => true,
};
/** Filters read what the command before them printed, never files: only flags, numbers and (for grep) one pattern. */
const FILTERS: Record<string, (args: string[]) => boolean> = {
  head: numbersOrFlags,
  tail: numbersOrFlags,
  sort: (args) => numbersOrFlags(args) && !args.some((x) => /^-[A-Za-z]*o/.test(x)),
  uniq: numbersOrFlags,
  wc: numbersOrFlags,
  cut: numbersOrFlags,
  column: numbersOrFlags,
  tr: () => true,
  grep: grepOverInput,
  egrep: grepOverInput,
  fgrep: grepOverInput,
};

function none(args: string[]): boolean {
  return args.length === 0;
}
function numbersOrFlags(args: string[]): boolean {
  return args.every((x) => x.startsWith("-") || /^[\d.,]+$/.test(x));
}
function grepOverInput(args: string[]): boolean {
  if (args.some((x) => /^-[A-Za-z]*[frRd]/.test(x) || x.startsWith("--file") || x.startsWith("--include") || x.startsWith("--dir"))) return false;
  return args.filter((x) => !x.startsWith("-") && !/^\d+$/.test(x)).length <= 1;
}

/** Shell words of one command line, split into commands by `|`, `||`, `&&`, `;` and new lines; undefined when it has
 * anything a plain status command does not need (substitutions, redirections, globs, escapes, background). */
function commands(line: string): { words: string[]; piped: boolean }[] | undefined {
  // Throwing away error output is harmless.
  const src = line.replace(/(^|\s)(2>&1|2>\/dev\/null|>\/dev\/null)(?=\s|$|[;|&])/g, "$1");
  const out: { words: string[]; piped: boolean }[] = [];
  let words: string[] = [];
  let word: string | undefined;
  let piped = false;
  const end = (next: boolean) => {
    if (word !== undefined) words.push(word);
    word = undefined;
    if (!words.length) return false;
    out.push({ words, piped });
    words = [];
    piped = next;
    return true;
  };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === "'" || c === '"') {
      const close = src.indexOf(c, i + 1);
      if (close < 0) return undefined;
      const inner = src.slice(i + 1, close);
      if (c === '"' && /[$`\\]/.test(inner)) return undefined;
      word = (word ?? "") + inner;
      i = close;
    } else if (c === " " || c === "\t") {
      if (word !== undefined) words.push(word);
      word = undefined;
    } else if (c === "|" || c === ";" || c === "\n" || c === "&") {
      const two = src.slice(i, i + 2);
      if (c === "&" && two !== "&&") return undefined;
      if (two === "||" || two === "&&") i++;
      if (!end(c === "|" && two !== "||")) return undefined;
    } else if (/[<>`$(){}\\*?[\]~!#]/.test(c)) {
      return undefined;
    } else {
      word = (word ?? "") + c;
    }
  }
  if (word !== undefined || words.length) end(false);
  else if (piped) return undefined;
  return out;
}

/** True when a shell command only reports the computer's state (see STATUS). */
export function systemStatusOnly(command: string): boolean {
  const list = commands(command.trim());
  if (!list?.length) return false;
  return list.every(({ words: [name, ...args], piped }) => {
    // A path in an argument may name a file anywhere; `df` only reports the disk it is on.
    if (name !== "df" && args.some((x) => x.includes("/"))) return false;
    const check = Object.hasOwn(STATUS, name) ? STATUS[name] : piped && Object.hasOwn(FILTERS, name) ? FILTERS[name] : undefined;
    return !!check && check(args);
  });
}

/** The agent's whole folder (`<data>/workspaces/<agent>`) a session's folder sits in; undefined for any other layout. */
export function agentRoot(workspace: string): string | undefined {
  const root = dirname(workspace);
  return basename(dirname(root)) === "workspaces" ? root : undefined;
}

/**
 * The folder a read opens for the rest of the session once allowed: the repository it is in, else its own folder.
 * Never the whole home or the disk.
 */
export function grantFolder(path: string, home = homedir()): string | undefined {
  let start = path;
  try {
    if (!statSync(path).isDirectory()) start = dirname(path);
  } catch {
    start = dirname(path);
  }
  for (let dir = start; dir !== dirname(dir) && dir !== home; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) return dir;
  }
  return start === home || start === dirname(start) ? undefined : start;
}

/** The path a summary shows: relative to the home when it is inside it. */
export function shownPath(p: string, home = homedir()): string {
  return within(p, home) && p !== home ? `~${sep}${relative(home, p)}` : p;
}

/** Credentials and private stores in a home folder that no agent's tool reads (relative to the home); machines.ts checks other computers' commands against them too. */
export const PRIVATE = [
  ".ssh",
  ".gnupg",
  ".aws",
  ".azure",
  ".kube",
  ".docker",
  ".netrc",
  ".npmrc",
  ".pypirc",
  ".git-credentials",
  ".password-store",
  ".config/gh",
  ".config/gcloud",
  ".local/share/keyrings",
  ".codex",
  ".claude/.credentials.json",
  ".claude.json",
  "Library/Keychains",
  "Library/Cookies",
  "Library/Messages",
  "Library/Mail",
  "Library/Safari",
  "Library/Application Support/Google/Chrome",
  "Library/Application Support/Firefox",
  "Library/Application Support/BraveSoftware",
  "Library/Application Support/Microsoft Edge",
  "Library/Application Support/Arc",
  "Library/Application Support/1Password",
  "Library/Application Support/com.apple.TCC",
  "Library/Group Containers/group.com.apple.notes",
];

/** The person's credentials and private stores in `home`, which no agent's tool reads. */
export function privateDirs(home = homedir()): string[] {
  return PRIVATE.map((p) => join(home, p));
}

/**
 * What a sandboxed brain may not read: the person's credentials and private stores, and the hub's data folder (its
 * conversations, vault, memory and the other agents' folders), except the session's own workspace, the rest of its
 * agent's folder (earlier tasks and dialogs) and `allow`. Its project folders (`folders`, agent-folders.ts) it reads
 * and writes like its own.
 */
export function confinement(
  dataDir: string,
  workspace: string,
  allow: string[] = [],
  home = homedir(),
  folders: string[] = [],
  /** The agent's folders for reading only: in the sandbox's reads, not its writes. */
  readFolders: string[] = [],
): { denyRead: string[]; allowRead: string[]; allowWrite: string[] } {
  const own = agentRoot(workspace);
  const allowRead = [workspace, ...(own && within(own, dataDir) ? [own] : []), ...allow.filter((d) => within(d, dataDir)), ...folders, ...readFolders];
  return { denyRead: [...privateDirs(home), dataDir], allowRead, allowWrite: [...userTemp(), ...folders] };
}

/**
 * The person's own temp folder (macOS: /var/folders/…/T, also seen as /private/var/…): system tools such as sips
 * write their scratch files there whatever TMPDIR says, and fail in the sandbox without it.
 */
function userTemp(): string[] {
  const t = tmpdir().replace(/\/+$/, "");
  return t.startsWith("/var/") ? [t, `/private${t}`] : [t];
}
