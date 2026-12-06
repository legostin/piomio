// Skills the person taught by showing a task in the agents' browser (docs/superpowers/specs/2026-10-31-teach-mode-design.md).
// hub_skill_save writes one on the person's tap: <dataDir>/skills/<name>/SKILL.md (frontmatter `taught: true`, `sites`)
// with the files the agent keeps from the recording, and one browser_submit rule per click the person pre-approved
// (created via "skill", noted `skill:<name>`). A skill shown in an app on a Mac (computer_teach) names its `apps` and
// belongs to that Mac: a computer_app rule per app and a computer_submit rule per pre-approved press, for each of its
// computers. Errors are English: they go back to the model.

import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join, resolve, sep } from "node:path";
import { stringify as toYaml } from "yaml";
import type { Locale, Rule, RuleCondition } from "@piomio/shared";
import { hostOf, parseFrontmatter } from "@piomio/shared";
import { tFor } from "./i18n.ts";
import { isSkillRule, skillRuleNote } from "./policy/engine.ts";
import type { RuleStore } from "./policy/rules.ts";
import { MAX_SCRIPT_BYTES } from "./signals/sandbox.ts";
import { SKILL_SCRIPT_FILE, SKILL_SCRIPT_PREV } from "./skill-scripts.ts";
import { USER_SKILLS, type Skill, type SkillApp, type SkillIndex } from "./skills.ts";

export const SKILL_NAME_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const MAX_SKILL_DESCRIPTION = 300;
export const MAX_SKILL_INSTRUCTIONS = 20_000;
export const MAX_SKILL_FILES = 20;
export const MAX_SKILL_FILE_BYTES = 5 * 1024 * 1024;
const MAX_SITES = 20;
const MAX_ALLOW = 10;
const MAX_LABEL = 120;
const MAX_APPS = 10;
const MAX_APP_ID = 200;
const MAX_APP_NAME = 100;
const MAX_APP_VERSION = 40;

/**
 * What the person agreed may run without a card: a click (browser_submit on `site`, on the control named `label`), a
 * press in an app on the skill's Mac (computer_submit in `app`, on the control named `label`), a request of the
 * agent's own (browser_request_send of `request.method` to an address that starts as `request.address` does), or a
 * call of another tool (`tool`) whose input is as `where` says.
 */
export interface SkillAllow {
  /** The site of a click or a request; a tool's call names none. */
  site?: string;
  /** Instead of a site: the app of a press, by its bundle id (one of the skill's `apps`). */
  app?: string;
  label?: string;
  request?: { method: string; address: string };
  /** A tool other than the browser's two, with what its input must be: every condition holds, or the call asks. */
  tool?: string;
  where?: RuleCondition[];
  maxAmount?: number;
  currency?: string;
}

const MAX_WHERE = 6;
/** Fields that name who a call reaches (as policy/engine.ts reads recipients). */
const RECIPIENT_FIELD = /^(?:to|cc|bcc|recipients?|chat|chat_?id|phone)$/i;
const MAX_WHERE_VALUE = 200;
/** A tool's input field: a top-level name, or a path into it ("issue.team"). */
const FIELD_RE = /^[A-Za-z_][\w-]*(?:\.[A-Za-z_][\w-]*){0,3}$/;

/**
 * `where` of a tool's pre-approval, as the rules engine's conditions. {to: "*@kolesa.kz"} is a pattern (* for what
 * may change), {team: "ENG"} that very value, {url: {domain: "kolesa.kz"}} an address on that site, {amount: {max:
 * 3000}} a number no larger. A list in the input (several recipients) passes when every item does.
 */
function whereConditions(v: unknown): RuleCondition[] {
  const example = 'e.g. {"to": "*@kolesa.kz"} or {"team": "ENG", "amount": {"max": 3000}}';
  if (!v || typeof v !== "object" || Array.isArray(v) || !Object.keys(v).length) fail(`allow.where is required with allow.tool: what the call's input must be for it to run without asking, ${example}. Without limits it is not pre-approved: the person answers its card each time.`);
  const entries = Object.entries(v as Record<string, unknown>);
  if (entries.length > MAX_WHERE) fail(`allow.where: at most ${MAX_WHERE} fields.`);
  return entries.map(([field, want]): RuleCondition => {
    if (!FIELD_RE.test(field)) fail(`allow.where: ${JSON.stringify(field)} is not a field of the tool's input.`);
    const text = (s: unknown, what: string): string => {
      if (typeof s !== "string" || !s.trim() || s.length > MAX_WHERE_VALUE) fail(`allow.where.${field}: ${what} is a string of up to ${MAX_WHERE_VALUE} characters.`);
      return (s as string).trim();
    };
    if (typeof want === "string") {
      const value = text(want, "the value");
      if (/^\*+$/.test(value)) fail(`allow.where.${field}: "*" alone allows anything; name what it may be, or leave the field out.`);
      return { field, op: value.includes("*") ? "glob" : "eq", value };
    }
    if (typeof want === "number" || typeof want === "boolean") return { field, op: "eq", value: String(want) };
    if (want && typeof want === "object" && !Array.isArray(want)) {
      const w = want as Record<string, unknown>;
      const keys = Object.keys(w);
      if (keys.length === 1 && keys[0] === "max") {
        if (typeof w.max !== "number" || !Number.isFinite(w.max) || w.max < 0) fail(`allow.where.${field}.max is a number, e.g. 3000.`);
        return { field, op: "max", value: w.max as number };
      }
      if (keys.length === 1 && keys[0] === "domain") return { field, op: "domain", value: siteHost(w.domain) ?? fail(`allow.where.${field}.domain: ${JSON.stringify(w.domain ?? null)} is not a site, e.g. kolesa.kz.`) };
    }
    return fail(`allow.where.${field}: a value, a pattern with *, {"max": number} or {"domain": "site"}, ${example}.`);
  });
}

/** A pre-approval's conditions in plain words, for the card: `to = *@kolesa.kz, amount ≤ 3000`. */
export function whereText(where: RuleCondition[]): string {
  return where.map((c) => (c.op === "max" ? `${c.field} ≤ ${c.value}` : c.op === "domain" ? `${c.field}: ${c.value}` : `${c.field} = ${c.value}`)).join(", ");
}

/** hub_skill_save's input, checked and normalized. */
export interface SkillSave {
  name: string;
  description: string;
  instructions: string;
  files: string[];
  sites: string[];
  allow: SkillAllow[];
  /** The apps it works in on a Mac; none for a skill of the browser or of tools alone. */
  apps: SkillApp[];
  /** With `apps`: the Mac it was taught on, as the agent named it (an id or a name; the hub resolves it). */
  machine?: string;
  replaces?: string;
  /** The skill's script (skill-scripts.ts): JavaScript for the mechanical part of the task, run with skill_run. */
  script?: string;
  /**
   * For a skill made from the person's repeated requests (habits/index.ts): the journal's ids of the requests the
   * agent considers the same job. The hub checks them before the person is asked.
   */
  habit?: { entries: string[] };
}

/** How many earlier requests hub_skill_save's `habit` may name. */
export const MAX_HABIT_ENTRIES = 20;

/** The rule note that ties a pre-approval to its skill. */
export const skillNote = skillRuleNote;

/** "5vodi.kz", "https://www.5vodi.kz/cart" → "5vodi.kz"; undefined for anything that is not one site. */
export function siteHost(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const s = v.trim().toLowerCase();
  if (!s || /[\s*?]/.test(s)) return undefined;
  const host = hostOf(s.includes("://") ? s : `https://${s}`);
  if (!host || (!host.includes(".") && host !== "localhost")) return undefined;
  return host.replace(/^www\./, "");
}

/** A run of digits, with the spaces (no-break ones too), commas and dots that group them ("2 400,50"). */
const DIGIT_RUN = /\d(?:[\s.,]?\d)*/g;

/** The rule's label condition: the exact name, or a pattern where the numbers in it may change ("Pay * ₸"). */
export function labelCondition(label: string): RuleCondition {
  const l = label.trim();
  return /\d/.test(l) ? { field: "label", op: "glob", value: l.replace(DIGIT_RUN, "*") } : { field: "label", op: "eq", value: l };
}

/** The rule one pre-approval becomes; a press in an app is for one computer of the skill (`machine`, its id). */
export function allowRule(skill: string, a: SkillAllow, machine?: string): Omit<Rule, "id" | "createdAt"> {
  if (a.tool) return { tool: a.tool, conditions: a.where ?? [], decision: "allow", note: skillNote(skill), createdVia: "skill" };
  if (a.app) {
    if (!machine) fail("A press in an app is pre-approved on one computer: the rule needs its id.");
    // A rule is matched against the call's input as written: the app's bundle id and the computer's id.
    const conditions: RuleCondition[] = [{ field: "app", op: "eq", value: a.app }, labelCondition(a.label ?? ""), { field: "machine", op: "eq", value: machine as string }];
    if (a.maxAmount !== undefined) conditions.push({ field: "amount", op: "max", value: a.maxAmount });
    if (a.currency) conditions.push({ field: "currency", op: "eq", value: a.currency });
    return { tool: "computer_submit", conditions, decision: "allow", note: skillNote(skill), createdVia: "skill" };
  }
  const site = a.site ?? "";
  const conditions: RuleCondition[] = a.request
    ? // The address is matched from its first character (scheme and host as approved), so nothing before the path can vary.
      [{ field: "url", op: "domain", value: site }, { field: "method", op: "eq", value: a.request.method }, { field: "url", op: "glob", value: a.request.address }]
    : [{ field: "url", op: "domain", value: site }, labelCondition(a.label ?? "")];
  if (a.maxAmount !== undefined) conditions.push({ field: "amount", op: "max", value: a.maxAmount });
  if (a.currency) conditions.push({ field: "currency", op: "eq", value: a.currency });
  return { tool: a.request ? "browser_request_send" : "browser_submit", conditions, decision: "allow", note: skillNote(skill), createdVia: "skill" };
}

/** The rule that lets a skill start working in one of its apps on one of its computers without the app's card. */
export function appRule(skill: string, app: Pick<SkillApp, "id">, machine: string): Omit<Rule, "id" | "createdAt"> {
  return { tool: "computer_app", conditions: [{ field: "app", op: "eq", value: app.id }, { field: "machine", op: "eq", value: machine }], decision: "allow", note: skillNote(skill), createdVia: "skill" };
}

/** A pre-approved call in an app as its rule covers it: the input to pass, and its limits in words. */
function coveredCall(r: Rule): string {
  const cond = (field: string) => r.conditions.find((c) => c.field === field);
  const label = cond("label");
  const input = ["app", "machine", "label"].flatMap((f) => (cond(f) ? [`${f}: ${JSON.stringify(cond(f)!.value)}`] : []));
  const max = cond("amount");
  const currency = cond("currency");
  const limits = [
    ...(label?.op === "glob" ? ["* is the number shown"] : []),
    ...(max ? [`amount up to ${max.value}${currency ? ` ${currency.value}` : ""}`] : currency ? [`in ${currency.value}`] : []),
  ];
  return `${r.tool} {${input.join(", ")}}${limits.length ? ` (${limits.join("; ")})` : ""}`;
}

/**
 * skill_load's last words for a skill that belongs to computers (`machines`: their ids as kept): where it works,
 * which of them is off or gone, and the calls its card covers there, spelled as the rules hold them (a rule matches
 * a call's input as written). "" for a skill that is not bound. English: for the model.
 */
export function boundSkillNote(name: string, machines: string[], computer: (id: string) => { name: string; online: boolean } | undefined, rules: Rule[]): string {
  if (!machines.length) return "";
  const places = machines.map((m) => {
    const c = computer(m);
    return c ? `${c.name} (machine "${m}"${c.online ? "" : ", offline now"})` : `machine "${m}" (no longer paired with the hub)`;
  });
  // By computer, the app before what is pressed in it.
  const at = (r: Rule) => machines.indexOf(String(r.conditions.find((c) => c.field === "machine")?.value ?? ""));
  const covered = rules
    .filter((r) => isSkillRule(r, name) && (r.tool === "computer_app" || r.tool === "computer_submit") && at(r) >= 0)
    .map((r) => ({ r, line: coveredCall(r) }))
    .sort((a, b) => at(a.r) - at(b.r) || a.r.tool.localeCompare(b.r.tool) || a.line.localeCompare(b.line))
    .map((x) => `- ${x.line}`);
  return (
    `\n\n---\nThis skill works only on ${places.join(", ")}. In a task that follows it, computer_app takes no other computer.\n` +
    (covered.length
      ? `These calls run there without a card. Pass app and machine exactly so, or the person is asked:\n${covered.join("\n")}`
      : "None of its calls is pre-approved: computer_app and computer_submit ask the person on a card.")
  );
}

const REQUEST_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** "POST https://api.5vodi.kz/v1/orders*" → the method and the address pattern (its host spelled out, no query). */
function allowRequest(v: unknown): { method: string; address: string; site: string } {
  const m = typeof v === "string" ? /^\s*([A-Za-z]+)\s+(\S+)\s*$/.exec(v) : null;
  const method = m?.[1].toUpperCase() ?? "";
  const example = 'e.g. "POST https://api.5vodi.kz/v1/orders*"';
  if (!m || !REQUEST_METHODS.has(method)) fail(`allow.request is a method (POST, PUT, PATCH or DELETE) and an address, ${example}.`);
  const address = /^https?:\/\//i.test(m![2]) ? m![2] : `https://${m![2]}`;
  const parts = /^(https?:\/\/)([^/?#*]+)(\/[^?#]*)$/i.exec(address);
  if (!parts || address.length > 300) fail(`allow.request: the address needs its host and a path, without a query, and * only in the path, ${example}.`);
  const site = siteHost(parts![2]) ?? fail(`allow.request: ${JSON.stringify(parts![2])} is not a site.`);
  return { method, address: `${parts![1].toLowerCase()}${parts![2].toLowerCase()}${parts![3]}`, site };
}

function fail(message: string): never {
  throw new Error(message);
}

function str(v: unknown, field: string, max: number): string {
  if (typeof v !== "string" || !v.trim()) fail(`${field} is required.`);
  const s = (v as string).trim();
  if (s.length > max) fail(`${field} is too long (at most ${max} characters).`);
  return s;
}

function list(v: unknown, field: string, max: number): unknown[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) return fail(`${field} must be a list.`);
  if (v.length > max) fail(`${field}: at most ${max}.`);
  return v;
}

/** `apps`: each one the app's bundle id and name (computer_app's result gives both), and the version it was shown in. */
function skillApps(v: unknown): SkillApp[] {
  const out = new Map<string, SkillApp>();
  for (const raw of list(v, "apps", MAX_APPS) as any[]) {
    const id = typeof raw?.id === "string" ? raw.id.trim() : "";
    const name = typeof raw?.name === "string" ? raw.name.trim() : "";
    if (!id || !name || /\s/.test(id) || id.length > MAX_APP_ID || name.length > MAX_APP_NAME) fail('apps: each one is {id, name}: the app\'s bundle id and its name, e.g. {"id": "com.apple.mail", "name": "Mail"}.');
    const version = typeof raw.version === "string" ? raw.version.trim() : typeof raw.version === "number" ? String(raw.version) : "";
    if (version.length > MAX_APP_VERSION) fail(`apps: the version of ${name} is too long (at most ${MAX_APP_VERSION} characters).`);
    if (!out.has(id.toLowerCase())) out.set(id.toLowerCase(), { id, name, ...(version ? { version } : {}) });
  }
  return [...out.values()];
}

/** Check hub_skill_save's fields (not yet the files or the names of other skills: see `checkSkillSave`). */
export function parseSkillSave(input: any): SkillSave {
  const i = input && typeof input === "object" ? input : {};
  const name = typeof i.name === "string" ? i.name.trim() : "";
  if (!SKILL_NAME_RE.test(name)) fail(`name must be lowercase Latin letters, digits and dashes, up to 40 characters, e.g. "order-water" (got ${JSON.stringify(i.name ?? null)}).`);
  const description = str(i.description, "description", MAX_SKILL_DESCRIPTION);
  const instructions = str(i.instructions, "instructions", MAX_SKILL_INSTRUCTIONS);
  const files = list(i.files, "files", MAX_SKILL_FILES).map((f) => (typeof f === "string" && f.trim() ? f.trim() : fail("files: each one is a path in your workspace, e.g. downloads/teach-1.md.")));
  const apps = skillApps(i.apps);
  const machine = typeof i.machine === "string" ? i.machine.trim() : "";
  if (apps.length && !machine) fail("machine is required with apps: the Mac the skill was taught on, by its id (computer_app's answer names it) or its name.");
  if (machine && !apps.length) fail("machine goes with apps: it is the Mac the skill's apps are on. A skill with no apps names no computer.");
  const allow = list(i.allow, "allow", MAX_ALLOW).map((raw: any): SkillAllow => {
    let a: SkillAllow;
    if (raw?.tool !== undefined && raw?.tool !== null && raw?.tool !== "") {
      if (raw?.label || raw?.request || raw?.site || raw?.app) fail("allow: one entry is a click (site and label), a press in an app (app and label), a request, or a tool with where, not several.");
      if (raw?.maxAmount !== undefined || raw?.currency !== undefined) fail('allow: a tool\'s amount limit goes in where, on the field that holds it, e.g. {"amount": {"max": 3000}}.');
      const tool = typeof raw.tool === "string" ? raw.tool.trim() : "";
      if (!/^[a-zA-Z0-9_-]{1,64}$/.test(tool)) fail(`allow.tool: ${JSON.stringify(raw.tool)} is not a tool's name.`);
      return { tool, where: whereConditions(raw.where) };
    }
    if (raw?.app !== undefined && raw?.app !== null && raw?.app !== "") {
      if (raw?.site || raw?.request) fail("allow: one entry is a click (site and label), a press in an app (app and label), a request, or a tool with where, not several.");
      // Named by its id or its name; kept as the id, which is what the rule holds.
      const want = typeof raw.app === "string" ? raw.app.trim().toLowerCase() : "";
      const app = apps.find((x) => x.id.toLowerCase() === want) ?? apps.find((x) => x.name.toLowerCase() === want);
      if (!app) fail(`allow.app: ${JSON.stringify(raw.app)} is not one of apps: ${apps.map((x) => `${x.name} (${x.id})`).join(", ") || "none were given"}.`);
      a = { app: app!.id, label: str(raw?.label, "allow.label", MAX_LABEL) };
    } else if (raw?.request !== undefined && raw?.request !== null && raw?.request !== "") {
      if (raw?.label) fail("allow: one entry is a click (label) or a request, not both.");
      const { site, ...request } = allowRequest(raw.request);
      a = { site, request };
    } else {
      const site = siteHost(raw?.site) ?? fail(`allow: ${JSON.stringify(raw?.site ?? null)} is not a site; give its address, e.g. 5vodi.kz.`);
      a = { site, label: str(raw?.label, "allow.label", MAX_LABEL) };
    }
    if (raw?.maxAmount !== undefined && raw?.maxAmount !== null) {
      const v = raw.maxAmount;
      const n = typeof v === "number" ? v : typeof v === "string" && /^\d+(?:\.\d+)?$/.test(v.trim()) ? Number(v.trim()) : Number.NaN;
      if (!Number.isFinite(n) || n <= 0) fail("allow.maxAmount must be a positive number, e.g. 3000.");
      a.maxAmount = n;
    }
    if (raw?.currency !== undefined && raw?.currency !== null && raw?.currency !== "") {
      const c = typeof raw.currency === "string" ? raw.currency.trim().toUpperCase() : "";
      if (!c || c.length > 10 || /\s/.test(c)) fail('allow.currency is the currency code, e.g. "KZT".');
      a.currency = c;
    }
    return a;
  });
  const sites = [
    ...new Set([
      ...list(i.sites, "sites", MAX_SITES).map((s) => siteHost(s) ?? fail(`sites: ${JSON.stringify(s)} is not a site; give its address, e.g. 5vodi.kz.`)),
      ...allow.flatMap((a) => (a.site ? [a.site] : [])),
    ]),
  ];
  const out: SkillSave = { name, description, instructions, files, sites, allow, apps, ...(machine ? { machine } : {}) };
  if (i.replaces !== undefined && i.replaces !== null && i.replaces !== "") out.replaces = str(i.replaces, "replaces", 40);
  if (i.script !== undefined && i.script !== null && i.script !== "") out.script = scriptText(i.script);
  if (i.habit !== undefined && i.habit !== null) {
    if (typeof i.habit !== "object" || Array.isArray(i.habit)) fail('habit must be {entries: [ids from the [Habits] note]}.');
    const entries = list(i.habit.entries, "habit.entries", MAX_HABIT_ENTRIES).map((e) =>
      typeof e === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(e.trim()) ? e.trim() : fail("habit.entries: each one is a request's id from the [Habits] note, e.g. hq_abc123."),
    );
    out.habit = { entries: [...new Set(entries)] };
  }
  return out;
}

/** A script's text as it is kept: at most 64 KB, with one line break at its end. */
export function scriptText(v: unknown): string {
  if (typeof v !== "string" || !v.trim()) fail("script is required: the whole JavaScript of the skill's script.");
  const code = `${(v as string).replace(/\s+$/, "")}\n`;
  if (Buffer.byteLength(code) > MAX_SCRIPT_BYTES) fail(`script is longer than ${MAX_SCRIPT_BYTES / 1024} KB.`);
  return code;
}

/** A path in the workspace (relative to it or absolute inside it): the real file, or what is wrong with it. */
function workspaceFile(path: string, workspace: string): string {
  let real: string;
  let root: string;
  try {
    real = realpathSync(resolve(workspace, path));
    root = realpathSync(workspace);
  } catch {
    return fail(`files: ${path}: no such file in your workspace.`);
  }
  if (real !== root && !real.startsWith(root + sep)) fail(`files: ${path} is outside your workspace.`);
  const st = statSync(real);
  if (!st.isFile()) fail(`files: ${path} is not a file.`);
  if (st.size > MAX_SKILL_FILE_BYTES) fail(`files: ${path} is larger than 5 MB.`);
  return real;
}

/**
 * What saving it would replace and the real files to copy, or why it cannot be saved: the name of a built-in, a
 * plugin's or the person's own skill is not taken over, and a taught skill is updated only when `replaces` names it.
 */
export function checkSkillSave(s: SkillSave, d: { skills: SkillIndex; skillsDir: string; workspace?: string }): { files: string[]; replaced?: string } {
  const taken = d.skills.get(s.name);
  if (taken && !taken.taught) {
    fail(
      taken.source === USER_SKILLS
        ? `The person already has a skill named "${s.name}" that was not taught by showing: pick another name.`
        : `"${s.name}" is a skill of ${taken.source === "piomio" ? "the hub" : `the ${taken.source} plugin`}: pick another name.`,
    );
  }
  if (s.replaces !== undefined) {
    if (!d.skills.get(s.replaces)?.taught) fail(`There is no taught skill "${s.replaces}" to replace: see the skills list (taught ones are marked).`);
    if (taken && s.replaces !== s.name) fail(`A taught skill named "${s.name}" exists already: to update it, pass replaces "${s.name}".`);
  } else if (taken) {
    fail(`A taught skill named "${s.name}" exists already: to update it, pass replaces "${s.name}"; for a new one, pick another name.`);
  }
  // A folder of that name that is not the skill being replaced (no SKILL.md, another name inside) is the person's.
  const target = join(d.skillsDir, s.name);
  if (existsSync(target) && target !== (s.replaces ? d.skills.get(s.replaces)?.dir : undefined)) fail(`The skills folder already has "${s.name}": pick another name.`);
  if (s.files.length && !d.workspace) fail("files: the files are on another computer; the hub keeps only files from a workspace on the hub. Save without files.");
  return { files: s.files.map((f) => workspaceFile(f, d.workspace!)), ...(s.replaces ? { replaced: s.replaces } : {}) };
}

/** An amount as the reader writes it: "3 000 ₸", "$34.50", "3 000 KZT". */
export function formatAmount(n: number, currency: string | undefined, locale: Locale): string {
  const digits = Number.isInteger(n) ? 0 : 2;
  if (currency && /^[A-Z]{3}$/.test(currency)) {
    try {
      return new Intl.NumberFormat(locale, { style: "currency", currency, currencyDisplay: "narrowSymbol", minimumFractionDigits: digits, maximumFractionDigits: 2 }).format(n);
    } catch {
      /* not a currency Intl knows */
    }
  }
  const num = new Intl.NumberFormat(locale, { minimumFractionDigits: digits, maximumFractionDigits: 2 }).format(n);
  return currency ? `${num} ${currency}` : num;
}

/**
 * The approval card's line: the skill, where it works when it has apps (`computers`: the names of its Macs; without
 * them the machine as it was given), then each click it may do without asking (numbers in a label shown as "…").
 */
export function skillSaveSummary(
  s: Pick<SkillSave, "name" | "description" | "allow" | "replaces" | "script"> & Partial<Pick<SkillSave, "apps" | "machine">>,
  locale: Locale,
  computers?: string[],
  /** For a skill made from the person's repeated requests: how many times they asked, as the hub counted. */
  asked?: number,
): string {
  const t = tFor(locale);
  const apps = s.apps ?? [];
  const machine = (computers?.length ? computers : [s.machine ?? ""]).join(", ");
  const head = s.replaces
    ? t("skills.update", { name: s.replaces === s.name ? s.name : `${s.replaces} → ${s.name}`, description: s.description })
    : t("skills.save", { name: s.name, description: s.description });
  const allows = s.allow.map((a) => {
    const amount = a.maxAmount !== undefined ? t("skills.allowAmount", { amount: formatAmount(a.maxAmount, a.currency, locale) }) : "";
    if (a.tool) return t("skills.allowTool", { tool: a.tool, where: whereText(a.where ?? []) });
    if (a.request) return t("skills.allowRequest", { method: a.request.method, address: a.request.address.replace(/^https:\/\//, ""), amount });
    const text = (a.label ?? "").trim();
    const label = labelCondition(text).op === "glob" ? text.replace(DIGIT_RUN, "…") : text;
    if (a.app) return t("skills.allowApp", { label, app: apps.find((x) => x.id === a.app)?.name ?? a.app, machine, amount });
    return t("skills.allow", { label, site: a.site ?? "", amount });
  });
  const where = apps.length ? [t("skills.worksIn", { apps: apps.map((x) => x.name).join(", "), machine })] : [];
  const from = asked ? [t("skills.fromRequests", { count: asked })] : [];
  return [head, ...from, ...(s.script ? [t("skills.withScript")] : []), ...where, ...allows].join(" · ");
}

/** "recording.md", "recording-2.md": a name not yet used in the folder (SKILL.md stays the skill's own). */
function freeName(name: string, used: Set<string>): string {
  const ext = extname(name);
  const stem = name.slice(0, name.length - ext.length) || "file";
  let candidate = name;
  for (let n = 2; used.has(candidate.toLowerCase()); n++) candidate = `${stem}-${n}${ext}`;
  used.add(candidate.toLowerCase());
  return candidate;
}

/**
 * Write the skill (after the person's tap): a replaced skill's folder and pre-approvals go first; then the files,
 * SKILL.md, one rule per pre-approval, its sites as known targets, and the index reloads. `machines`: the computers a
 * skill with apps belongs to (their ids): each gets a rule per app and per pre-approved press there.
 */
export function saveTaughtSkill(
  s: SkillSave,
  checked: { files: string[]; replaced?: string },
  d: { skills: SkillIndex; rules: RuleStore; skillsDir: string; agentId: string; machines?: string[]; now?: Date; /** The habit it is made from (habits/index.ts). */ habit?: string },
): { dir: string; files: string[]; rules: Rule[] } {
  const now = (d.now ?? new Date()).toISOString();
  const old = checked.replaced ? d.skills.get(checked.replaced) : undefined;
  let created = now;
  // Where it came from (the skills list shows it): made from the person's repeated requests. An update keeps it.
  let origin: { from: "requests"; habit: string; learned: string } | undefined = d.habit ? { from: "requests", habit: d.habit, learned: now } : undefined;
  if (!origin && old?.origin) origin = { from: "requests", habit: old.origin.habit, learned: old.origin.at };
  // An update that brings no script keeps the one the skill has (and the version before it).
  const kept = old ? { script: readOr(join(old.dir, SKILL_SCRIPT_FILE)), prev: readOr(join(old.dir, SKILL_SCRIPT_PREV)) } : {};
  if (old) {
    try {
      const prev = parseFrontmatter(readFileSync(join(old.dir, "SKILL.md"), "utf8")).data.created;
      if (typeof prev === "string") created = prev;
    } catch {
      /* the old SKILL.md is unreadable: a new date */
    }
    rmSync(old.dir, { recursive: true, force: true });
  }
  removeSkillRules(d.rules, [s.name, ...(checked.replaced ? [checked.replaced] : [])]);

  const dir = join(d.skillsDir, s.name);
  mkdirSync(dir, { recursive: true });
  const used = new Set(["skill.md", SKILL_SCRIPT_FILE, SKILL_SCRIPT_PREV]);
  const files = checked.files.map((src) => {
    const name = freeName(basename(src), used);
    cpSync(src, join(dir, name), { dereference: true });
    return name;
  });
  const front = { name: s.name, description: s.description, taught: true, sites: s.sites, ...(s.apps.length ? { apps: s.apps } : {}), agent: d.agentId, created, updated: now, ...(origin ?? {}) };
  writeFileSync(join(dir, "SKILL.md"), `---\n${toYaml(front).trimEnd()}\n---\n\n${s.instructions.trim()}\n`);
  const script = s.script ?? kept.script;
  const prev = s.script !== undefined && kept.script !== undefined && kept.script !== s.script ? kept.script : kept.prev;
  if (script !== undefined) writeFileSync(join(dir, SKILL_SCRIPT_FILE), script);
  if (script !== undefined && prev !== undefined) writeFileSync(join(dir, SKILL_SCRIPT_PREV), prev);

  const machines = s.apps.length ? [...new Set(d.machines ?? [])] : [];
  const rules = [
    ...s.apps.flatMap((app) => machines.map((m) => appRule(s.name, app, m))),
    ...s.allow.flatMap((a) => (a.app ? machines.map((m) => allowRule(s.name, a, m)) : [allowRule(s.name, a)])),
  ].map((r) => d.rules.create(r));
  d.rules.addKnownTargets(s.sites.flatMap((h) => [h, `www.${h}`]));
  // A recipient or a site the person approved by name is one they know: a pattern ("*@kolesa.kz") names nobody, so
  // after outside content a call to someone new there still asks (policy/engine.ts allowedByRule).
  const names = (c: RuleCondition): string[] => {
    if (c.op === "domain") return [c.value, `www.${c.value}`];
    return c.op === "eq" && (c.value.includes("@") || RECIPIENT_FIELD.test(c.field.split(".").pop()!)) ? [c.value.toLowerCase()] : [];
  };
  d.rules.addKnownTargets(s.allow.flatMap((a) => (a.where ?? []).flatMap(names)));
  d.skills.reload();
  return { dir, files, rules };
}

/** The pre-approvals of these skills (rules created via "skill" with their note). */
function removeSkillRules(rules: RuleStore, names: string[]): number {
  const notes = new Set(names.map(skillNote));
  let n = 0;
  for (const r of rules.list()) {
    if (r.createdVia === "skill" && r.note && notes.has(r.note)) {
      rules.remove(r.id);
      n++;
    }
  }
  return n;
}

/** hub_skill_delete: a taught skill's folder and its pre-approvals. */
export function deleteTaughtSkill(name: string, d: { skills: SkillIndex; rules: RuleStore }): { rules: number } {
  const s = d.skills.get(name);
  if (!s) fail(`There is no skill "${name}".`);
  if (!s.taught) fail(`"${name}" was not taught by showing: only taught skills can be deleted this way.`);
  rmSync(s.dir, { recursive: true, force: true });
  const rules = removeSkillRules(d.rules, [name]);
  d.skills.reload();
  return { rules };
}

function readOr(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

/** A taught skill's script, when it has one. */
export function readSkillScript(skill: Pick<Skill, "dir">): string | undefined {
  return readOr(join(skill.dir, SKILL_SCRIPT_FILE));
}

/**
 * skill_script_save: a new version of a taught skill's script. The one it had stays beside it as the previous version.
 * Nothing else of the skill changes (its sites and pre-approvals are the person's, through hub_skill_save's card).
 */
export function saveSkillScript(skill: Pick<Skill, "dir" | "taught" | "name">, code: string): { replaced: boolean } {
  if (!skill.taught) fail(`"${skill.name}" was not taught by showing: only a taught skill has a script.`);
  const file = join(skill.dir, SKILL_SCRIPT_FILE);
  const old = readOr(file);
  if (old === code) fail("That is the script the skill already has: nothing changed.");
  if (old !== undefined) writeFileSync(join(skill.dir, SKILL_SCRIPT_PREV), old);
  writeFileSync(file, code);
  return { replaced: old !== undefined };
}

/** skill_script_save restore: the previous version becomes the script again, and the one it replaces becomes the previous. */
export function restoreSkillScript(skill: Pick<Skill, "dir" | "name">): void {
  const file = join(skill.dir, SKILL_SCRIPT_FILE);
  const prevFile = join(skill.dir, SKILL_SCRIPT_PREV);
  const prev = readOr(prevFile);
  if (prev === undefined) fail(`"${skill.name}" has no previous version of its script to go back to.`);
  const now = readOr(file);
  if (now === undefined) renameSync(prevFile, file);
  else {
    writeFileSync(prevFile, now);
    writeFileSync(file, prev as string);
  }
}

/**
 * Why the hub cannot run the script of the skill `name` by itself (a trigger's scriptRun); undefined when it can. A
 * trigger's run follows its skill whoever holds it (SkillIndex.forAgent `also`), so the holder is not asked about.
 * English: it goes back to the model.
 */
export function noModelProblem(skills: Pick<SkillIndex, "get">, name: string): string | undefined {
  const skill = skills.get(name);
  if (!skill) return `there is no skill "${name}" on the hub`;
  if (!skill.taught) return "it was neither taught by showing nor saved as a script, so it has no script";
  if (readSkillScript(skill) === undefined) return "it has no script yet: write one with skill_script_save after a run by hand has proven the steps";
  return undefined;
}
