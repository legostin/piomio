// Input validation for creating and updating triggers (shared by agent tools and the UI API).
// Messages are English for the model; the code and params give people the same error in their language.

import { randomBytes } from "node:crypto";
import { TriggerError, type ErrorParams } from "./errors.ts";
import type { SourceCheck } from "./host.ts";
import { cronError, defaultReport, parseDateTime, timeError } from "./schedule.ts";
import { networkPattern } from "../egress.ts";
import { matchError } from "./match.ts";
import { BUILTIN_SOURCES, TRIGGER_KINDS, type Subscription, type Trigger, type TriggerInput, type TriggerKind } from "./types.ts";
import { parseJsonPath, selectorError, WatchError } from "./watch.ts";

export class ValidationError extends TriggerError {}

export const MIN_WATCH_MINUTES = 5;
export const MAX_WATCH_MINUTES = 7 * 24 * 60;
export const DEFAULT_WATCH_MINUTES = 60;
export const DEFAULT_MAX_RUNS = 24;
export const DEFAULT_HEARTBEAT_TIMES = ["10:00", "18:00"];
export const DEFAULT_WEEKDAYS = [1, 2, 3, 4, 5];

export const MAX_ON = 20;
export const MAX_CONFIG_BYTES = 8 * 1024;
export const MAX_SCRIPT_BYTES = 64 * 1024;
export const MAX_HOSTS = 30;
export const MIN_BATCH_SECONDS = 5;
export const MAX_BATCH_SECONDS = 3600;
export const MAX_BATCH_SIGNALS = 500;
export const MAX_BRIEF = 2000;
export const MAX_TRIAGE_PER_DAY = 2000;
export const DEFAULT_TRIAGE_PER_DAY = 200;
/** A no-model run's fixed input (Trigger.scriptRun.input), as JSON. */
export const MAX_SCRIPT_INPUT_BYTES = 16 * 1024;

const fail = (code: string, message: string, params?: ErrorParams): never => {
  throw new ValidationError(code, message, params);
};

/** Rethrow a problem found by a checker (cron, time, selector, JSON path) as a validation error. */
const failWith = (e: TriggerError): never => fail(e.code, e.message, e.params);

export const newTriggerId = () => `t_${randomBytes(5).toString("hex")}`;
export const newSecret = () => randomBytes(24).toString("base64url");

const str = (v: unknown, field: string, max: number): string => {
  if (typeof v !== "string" || !v.trim()) fail("required", `Field ${field} is required`, { field });
  const s = (v as string).trim();
  if (s.length > max) fail("tooLong", `Field ${field} is too long (at most ${max} characters)`, { field, max });
  return s;
};

const optStr = (v: unknown, field: string, max: number): string | undefined => {
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v !== "string") fail("notString", `Field ${field} must be a string`, { field });
  return str(v, field, max);
};

function checkUrl(v: unknown): string {
  const url = str(v, "url", 2000);
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return fail("badUrl", `Invalid address "${url}": a full URL is required, e.g. https://example.com/page`, { url });
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") fail("httpOnly", "Only http and https addresses are supported");
  return u.toString();
}

function checkInterval(v: unknown): number {
  const n = Number(v);
  if (!Number.isFinite(n)) fail("intervalNumber", "intervalMinutes must be a number of minutes");
  if (n < MIN_WATCH_MINUTES) fail("intervalMin", `The check interval must be at least ${MIN_WATCH_MINUTES} minutes (got ${n})`, { min: MIN_WATCH_MINUTES, value: n });
  if (n > MAX_WATCH_MINUTES) fail("intervalMax", `The check interval must be at most a week (${MAX_WATCH_MINUTES} minutes)`, { max: MAX_WATCH_MINUTES });
  return Math.round(n);
}

function checkTimes(v: unknown): string[] {
  if (!Array.isArray(v) || !v.length) fail("timesList", 'times must be a non-empty list of "HH:MM" times, e.g. ["10:00", "18:00"]');
  for (const t of v as unknown[]) {
    const e = timeError(t);
    if (e) failWith(e);
  }
  return [...new Set(v as string[])].sort();
}

function checkWeekdays(v: unknown): number[] {
  if (!Array.isArray(v) || !v.length) fail("weekdaysList", "weekdays must be a non-empty list of weekdays 0-6 (0 = Sunday)");
  for (const d of v as unknown[])
    if (!Number.isInteger(d) || (d as number) < 0 || (d as number) > 6) fail("weekdayRange", `Weekday ${String(d)} is outside 0-6 (0 = Sunday)`, { value: String(d) });
  return [...new Set(v as number[])].sort();
}

function checkMaxRuns(v: unknown): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 1000) fail("maxRuns", "maxRunsPerDay must be an integer from 1 to 1000");
  return n;
}

function checkReport(v: unknown, kind: TriggerKind): boolean {
  if (typeof v !== "boolean") fail("reportBool", "report must be true or false");
  if (v && kind !== "schedule" && kind !== "once")
    fail("reportKind", "Only schedule and once triggers can be reports: other kinds speak through notify when something needs attention", { kind });
  return v as boolean;
}

function checkAt(v: unknown, tz: string, now: Date): string {
  const s = str(v, "at", 64);
  const d = parseDateTime(s, tz);
  if (!d)
    return fail("badTime", `Cannot parse the time "${s}": use ISO format, e.g. 2026-10-27T09:00 (the user's local time) or 2026-10-27T06:00:00Z`, { value: s });
  if (d.getTime() <= now.getTime()) fail("pastTime", `The time "${s}" has already passed`, { value: s });
  return d.toISOString();
}

function checkWatchTarget(selector: unknown, jsonPath: unknown): { selector?: string; jsonPath?: string } {
  const sel = optStr(selector, "selector", 500);
  const jp = optStr(jsonPath, "jsonPath", 500);
  if (sel && jp) fail("selectorOrJsonPath", "Specify only one: selector (for HTML) or jsonPath (for JSON)");
  if (sel) {
    const e = selectorError(sel);
    if (e) failWith(e);
  }
  if (jp) {
    try {
      parseJsonPath(jp);
    } catch (e) {
      if (e instanceof WatchError) failWith(e);
      throw e;
    }
  }
  return { selector: sel, jsonPath: jp };
}

const SIGNAL_TYPE = /^[a-z][a-z0-9-]*(\.[a-z0-9_-]+)+$/;
const isBuiltin = (type: unknown): boolean => (BUILTIN_SOURCES as readonly string[]).includes(type as string);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The kind a built-in source maps to, given its config. */
const builtinKind = (type: string, config: Record<string, unknown>, input: TriggerInput): TriggerKind =>
  type === "time.cron" ? (config.times !== undefined || config.weekdays !== undefined || input.times !== undefined ? "heartbeat" : "schedule") : type === "time.at" ? "once" : type === "web.page" ? "watch" : "event";

/**
 * Turn a built-in `on` entry (time.cron, time.at, web.page, web.webhook) into the trigger's kind and its fields,
 * leaving the other subscriptions in `on`. Input without such an entry comes back unchanged, except that a new
 * trigger (`create`) with subscriptions and no kind is a signal trigger.
 */
export function normalizeOn(input: TriggerInput, o: { create?: boolean } = {}): TriggerInput {
  if (!input || typeof input !== "object" || !Array.isArray(input.on)) return input;
  const builtin = input.on.filter((s) => isObject(s) && isBuiltin(s.type));
  if (!builtin.length) return o.create && input.kind === undefined && input.on.length ? { ...input, kind: "signal" } : input;
  if (builtin.length > 1) fail("onBuiltinTwice", "Only one built-in source (time.cron, time.at, web.page, web.webhook) fits in one trigger");
  const entry = builtin[0];
  // A built-in source becomes the trigger's kind, which keeps no filter: one given here would be lost without a word.
  if (entry.where !== undefined && entry.where !== null)
    fail("onWhereBuiltin", `A filter (where) does not apply to the built-in source ${entry.type}: return { drop } from the trigger's script for what does not matter`, { type: entry.type });
  const config = isObject(entry.config) ? entry.config : {};
  if (entry.type === "time.cron") {
    const cron = config.cron !== undefined || input.cron !== undefined;
    if (cron && (config.times !== undefined || input.times !== undefined)) fail("cronAndTimes", "A time.cron source takes either cron or times (with weekdays), not both");
    // Weekdays make it a review at its times (10:00 and 18:00 by default): the cron line would be dropped without a word.
    if (cron && (config.weekdays !== undefined || input.weekdays !== undefined))
      fail("cronAndWeekdays", "A time.cron source takes weekdays only with times: with cron, put the weekdays in the cron line (its fifth field, e.g. '0 9 * * 1-5')");
  }
  const kind = builtinKind(entry.type, config, input);
  if (input.kind !== undefined && input.kind !== kind)
    fail("onKindConflict", `The source ${entry.type} does not fit a trigger of kind ${String(input.kind)}`, { type: entry.type, kind: String(input.kind) });
  const fields: Record<string, unknown> = {};
  switch (entry.type) {
    case "time.cron":
      for (const k of ["cron", "times", "weekdays"]) fields[k] = config[k];
      break;
    case "time.at":
      fields.at = config.at;
      break;
    case "web.page":
      for (const k of ["url", "selector", "jsonPath", "intervalMinutes"]) fields[k] = config[k];
      break;
    case "web.webhook":
      fields.verify = config.verify;
      break;
  }
  const out: TriggerInput = { ...input, kind, on: input.on.filter((s) => s !== entry) };
  for (const [field, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    const have = (input as Record<string, unknown>)[field];
    if (have !== undefined && JSON.stringify(have) !== JSON.stringify(value)) fail("onFieldConflict", `${field} is given twice with different values (in the trigger and in the ${entry.type} config)`, { field });
    (out as Record<string, unknown>)[field] = value;
  }
  return out;
}

/** Validate subscriptions that stay in `on`; returns them in canonical shape. */
function checkOn(v: unknown, kind: TriggerKind): Subscription[] {
  if (!Array.isArray(v)) return fail("onType", "on must be a list of subscriptions", { type: String(v) });
  if (v.length > MAX_ON) fail("onTooMany", `A trigger can subscribe to at most ${MAX_ON} signal types`, { max: MAX_ON });
  const out: Subscription[] = [];
  for (const raw of v as unknown[]) {
    const type = isObject(raw) ? raw.type : undefined;
    if (typeof type !== "string" || !SIGNAL_TYPE.test(type))
      fail("onType", `Invalid signal type "${String(type)}": use a dotted name like source.event, e.g. composio.gmail_new_message`, { type: String(type) });
    if (isBuiltin(type)) fail("onKindConflict", `The source ${String(type)} does not fit a trigger of kind ${kind}`, { type: String(type), kind });
    const sub = raw as Record<string, unknown>;
    const name = type as string;
    const s: Subscription = { type: name };
    if (sub.config !== undefined && sub.config !== null) {
      if (!isObject(sub.config) || Buffer.byteLength(JSON.stringify(sub.config)) > MAX_CONFIG_BYTES)
        fail("configTooBig", `The config of ${name} is too big (at most ${MAX_CONFIG_BYTES / 1024} KB)`, { type: name, max: MAX_CONFIG_BYTES / 1024 });
      s.config = sub.config as Record<string, unknown>;
    }
    if (sub.where !== undefined && sub.where !== null) {
      const reason = matchError(sub.where);
      if (reason) fail("whereInvalid", `The filter (where) is not valid: ${reason}`, { reason });
      s.where = sub.where as Subscription["where"];
    }
    out.push(s);
  }
  return out;
}

/** An `on` entry the registry has no working source for now, kept with a word for whoever made it. */
export interface SourceNote {
  type: string;
  status: "unknown" | "offline" | "refused";
  source?: string;
  why?: string;
}

/**
 * The registry's word on each `on` entry that stays in `on` (other sources, after normalizeOn): throws for a config its
 * source's schema refuses; gives a note for a type no source brings now, a plugin that does not run, a refused
 * declaration (kept, since a plugin may be off for now). Without a registry, nothing to say.
 */
export function checkSources(check: ((type: string, config: Record<string, unknown>) => SourceCheck) | undefined, on: unknown): SourceNote[] {
  const notes: SourceNote[] = [];
  if (!check || !Array.isArray(on)) return notes;
  for (const entry of on) {
    if (!isObject(entry) || typeof entry.type !== "string") continue;
    const type = entry.type;
    const r = check(type, isObject(entry.config) ? entry.config : {});
    if (r.status === "config")
      fail("sourceConfig", `The config of ${type} does not fit its source (plugin ${r.source}): ${r.problem}. Its config schema is in trigger_sources.`, { type, source: r.source, problem: r.problem });
    if (r.status === "unknown") notes.push({ type, status: "unknown" });
    if (r.status === "offline") notes.push({ type, status: "offline", source: r.source });
    if (r.status === "refused") notes.push({ type, status: "refused", source: r.source, why: r.why });
  }
  return notes;
}

/** Asking instead of waking: true is the defaults; each number within its bounds. */
function checkAsk(v: unknown): { graceSec: number; perHour: number } {
  const a = isObject(v) ? v : {};
  const grace = a.graceSec === undefined || a.graceSec === null ? ASK_GRACE_SEC : Number(a.graceSec);
  if (!Number.isInteger(grace) || grace < 0 || grace > MAX_ASK_GRACE_SEC) fail("askGrace", `ask.graceSec must be an integer from 0 to ${MAX_ASK_GRACE_SEC} seconds`, { max: MAX_ASK_GRACE_SEC });
  const perHour = a.perHour === undefined || a.perHour === null ? ASK_PER_HOUR : Number(a.perHour);
  if (!Number.isInteger(perHour) || perHour < 1 || perHour > MAX_ASK_PER_HOUR) fail("askPerHour", `ask.perHour must be an integer from 1 to ${MAX_ASK_PER_HOUR}`, { max: MAX_ASK_PER_HOUR });
  return { graceSec: grace, perHour };
}

function checkBatch(v: unknown): { windowSec: number; max?: number } {
  const b = isObject(v) ? v : {};
  const w = Number(b.windowSec);
  if (!Number.isInteger(w) || w < MIN_BATCH_SECONDS || w > MAX_BATCH_SECONDS)
    fail("batchWindow", `batch.windowSec must be from ${MIN_BATCH_SECONDS} to ${MAX_BATCH_SECONDS} seconds`, { min: MIN_BATCH_SECONDS, max: MAX_BATCH_SECONDS });
  const out: { windowSec: number; max?: number } = { windowSec: w };
  if (b.max !== undefined && b.max !== null) {
    const m = Number(b.max);
    if (!Number.isInteger(m) || m < 1 || m > MAX_BATCH_SIGNALS) fail("batchMax", `batch.max must be an integer from 1 to ${MAX_BATCH_SIGNALS}`, { max: MAX_BATCH_SIGNALS });
    out.max = m;
  }
  return out;
}

/** A script host as a trigger keeps it (lower case, `*.domain` or a public IP), or undefined when it is not one. */
export function hostPattern(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  try {
    return networkPattern(v.trim());
  } catch {
    return undefined;
  }
}

/**
 * A host the script may reach: a DNS name or *.domain (or a public IP), nothing else. There is no public-suffix list, so
 * wildcards such as *.co.uk pass; but an agent's call that gives a script a host its trigger did not have counts as an
 * outside action (tools.ts addedHosts), so policy decides each new one as it does any: the person's yes on its card, a
 * rule of theirs, or auto mode's reviewer.
 */
function checkHost(v: unknown): string {
  return (
    hostPattern(v) ??
    fail("hostInvalid", `"${String(v)}" is not a valid host: use a host name like example.com, *.example.com or a public IP, with no scheme, port or path`, { host: String(v) })
  );
}

function checkScript(v: unknown): { code: string; hosts: string[] } {
  const sc = isObject(v) ? v : {};
  if (typeof sc.code !== "string" || !sc.code.trim()) fail("required", "Field script.code is required", { field: "script.code" });
  const code = sc.code as string;
  if (Buffer.byteLength(code) > MAX_SCRIPT_BYTES) fail("scriptTooBig", `The script is too long (at most ${MAX_SCRIPT_BYTES / 1024} KB)`, { max: MAX_SCRIPT_BYTES / 1024 });
  const hostsIn = sc.hosts === undefined || sc.hosts === null ? [] : sc.hosts;
  if (!Array.isArray(hostsIn)) fail("hostInvalid", `"${String(hostsIn)}" is not a valid host: hosts must be a list`, { host: String(hostsIn) });
  if ((hostsIn as unknown[]).length > MAX_HOSTS) fail("hostsTooMany", `The script can reach at most ${MAX_HOSTS} hosts`, { max: MAX_HOSTS });
  return { code, hosts: [...new Set((hostsIn as unknown[]).map(checkHost))] };
}

function checkTriage(v: unknown): { brief: string } {
  const brief = isObject(v) && typeof v.brief === "string" ? v.brief.trim() : "";
  if (!brief) fail("briefRequired", "triage.brief is required: say what is worth waking the agent for");
  if (brief.length > MAX_BRIEF) fail("briefTooLong", `triage.brief is too long (at most ${MAX_BRIEF} characters)`, { max: MAX_BRIEF });
  return { brief };
}

function checkTriagePerDay(v: unknown): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > MAX_TRIAGE_PER_DAY) fail("triageLimit", `triagePerDay must be an integer from 1 to ${MAX_TRIAGE_PER_DAY}`, { max: MAX_TRIAGE_PER_DAY });
  return n;
}

const VERIFY_KINDS = ["github", "stripe", "hmac-sha256"];

/** How a webhook sender is verified; HMAC kinds name a vault entry, never hold the secret. */
function checkVerify(v: unknown): NonNullable<Trigger["verify"]> {
  const o = isObject(v) ? v : {};
  if (o.kind === "secret") {
    if (Object.keys(o).length === 1) return { kind: "secret" };
  } else if (typeof o.kind === "string" && VERIFY_KINDS.includes(o.kind) && typeof o.secretRef === "string" && /^vault:\/\/[A-Za-z0-9_.-]+$/.test(o.secretRef)) {
    const out = { kind: o.kind, secretRef: o.secretRef } as { kind: "github" | "stripe" | "hmac-sha256"; secretRef: string; header?: string };
    if (o.header !== undefined) {
      if (typeof o.header !== "string" || !/^[A-Za-z0-9-]{1,100}$/.test(o.header)) return fail("verifyInvalid", "verify is not valid: header must be an HTTP header name", {});
      out.header = o.header;
    }
    if (Object.keys(o).every((k) => ["kind", "secretRef", "header"].includes(k))) return out;
  }
  return fail("verifyInvalid", 'verify is not valid: use { kind: "secret" } or { kind: "github" | "stripe" | "hmac-sha256", secretRef: "vault://<id>", header? }', {});
}

/** A question waits this long for the person to answer in the conversation themselves; at most this many messages an hour. */
const ASK_GRACE_SEC = 300;
const MAX_ASK_GRACE_SEC = 3600;
const ASK_PER_HOUR = 6;
const MAX_ASK_PER_HOUR = 60;
const isUnset = (v: unknown) => v === null || v === undefined;

/** scriptRun as given: true or {input}; undefined when it is cleared (null, false). */
function checkScriptRun(v: unknown): Trigger["scriptRun"] {
  if (v === false || isUnset(v)) return undefined;
  if (v === true) return { input: {} };
  const shape = () => fail("scriptRunShape", 'scriptRun must be {"input": {…}} (or true for no input): what the skill\'s script gets each run');
  if (typeof v !== "object" || Array.isArray(v)) shape();
  const input = (v as { input?: unknown }).input ?? {};
  if (typeof input !== "object" || input === null || Array.isArray(input)) shape();
  let size = 0;
  try {
    size = Buffer.byteLength(JSON.stringify(input));
  } catch {
    shape();
  }
  if (size > MAX_SCRIPT_INPUT_BYTES) fail("scriptRunTooBig", `scriptRun.input is too big (at most ${MAX_SCRIPT_INPUT_BYTES / 1024} KB as JSON)`, { max: MAX_SCRIPT_INPUT_BYTES / 1024 });
  if ("trigger" in (input as object)) fail("scriptRunReserved", "scriptRun.input.trigger is the hub's: each run puts there why it fired and what came in");
  return { input: JSON.parse(JSON.stringify(input)) as Record<string, unknown> };
}

/** A run with no model is a skill's script: without a skill there is nothing to run. */
function scriptRunNeedsSkill(t: Trigger): void {
  if (t.scriptRun && !t.skill) fail("scriptRunNeedsSkill", "scriptRun runs a skill's script with no model: set `skill` to that skill's name (or clear scriptRun with null)");
}

/**
 * triagePerDay bounds the quick check and the script's pio.llm.ask together: kept while the trigger has either, stored
 * with its default when it has a quick check, gone when it has neither.
 */
function keepTriagePerDay(t: Trigger): void {
  if (!t.triage && !t.script) delete t.triagePerDay;
  else if (t.triage) t.triagePerDay ??= DEFAULT_TRIAGE_PER_DAY;
}

export interface BuildOptions {
  now: Date;
  tz: string;
  defaultAgent: string;
  createdBy: string;
}

export function buildTrigger(input: TriggerInput, o: BuildOptions): Trigger {
  if (!input || typeof input !== "object") fail("noData", "No trigger data");
  const kind = input.kind as TriggerKind;
  if (!TRIGGER_KINDS.includes(kind))
    fail("unknownKind", `Unknown trigger kind "${String(input.kind)}". Allowed: ${TRIGGER_KINDS.join(", ")}`, { kind: String(input.kind), kinds: TRIGGER_KINDS.join(", ") });
  const prompt = str(input.prompt, "prompt", 8000);
  const name = input.name === undefined || input.name === "" ? prompt.split("\n")[0].slice(0, 60) : str(input.name, "name", 120);
  const nowIso = o.now.toISOString();
  const t: Trigger = {
    id: newTriggerId(),
    kind,
    name,
    prompt,
    agentId: optStr(input.agent ?? input.agentId, "agent", 64) ?? o.defaultAgent,
    enabled: input.enabled ?? true,
    maxRunsPerDay: input.maxRunsPerDay === undefined ? DEFAULT_MAX_RUNS : checkMaxRuns(input.maxRunsPerDay),
    createdAt: nowIso,
    updatedAt: nowIso,
    createdBy: o.createdBy,
    state: {},
  };
  const skill = optStr(input.skill, "skill", 64);
  if (skill) t.skill = skill;
  const scriptRun = checkScriptRun(input.scriptRun);
  if (scriptRun) t.scriptRun = scriptRun;
  scriptRunNeedsSkill(t);
  switch (kind) {
    case "schedule": {
      const e = cronError(input.cron);
      if (e) failWith(e);
      t.cron = (input.cron as string).trim().replace(/\s+/g, " ");
      break;
    }
    case "once":
      t.at = checkAt(input.at, o.tz, o.now);
      break;
    case "watch":
      t.url = checkUrl(input.url);
      t.intervalMinutes = input.intervalMinutes === undefined ? DEFAULT_WATCH_MINUTES : checkInterval(input.intervalMinutes);
      Object.assign(t, checkWatchTarget(input.selector, input.jsonPath));
      break;
    case "event":
      t.secret = newSecret();
      break;
    case "heartbeat":
      t.times = input.times === undefined ? [...DEFAULT_HEARTBEAT_TIMES] : checkTimes(input.times);
      t.weekdays = input.weekdays === undefined ? [...DEFAULT_WEEKDAYS] : checkWeekdays(input.weekdays);
      break;
    case "signal":
      break;
  }
  if (!isUnset(input.verify)) {
    if (kind !== "event") fail("verifyEventOnly", "verify applies only to webhook triggers (kind event)", { kind });
    t.verify = checkVerify(input.verify);
  }
  if (!isUnset(input.on)) {
    const on = checkOn(input.on, kind);
    if (on.length) t.on = on;
  }
  if (kind === "signal" && !t.on?.length) fail("signalNeedsOn", "A signal trigger needs at least one subscription (on) to a source other than time.cron, time.at, web.page or web.webhook");
  if (!isUnset(input.batch)) t.batch = checkBatch(input.batch);
  if (!isUnset(input.ask) && input.ask !== false) t.ask = checkAsk(input.ask);
  if (!isUnset(input.script)) t.script = checkScript(input.script);
  if (!isUnset(input.triage)) t.triage = checkTriage(input.triage);
  if (!isUnset(input.triagePerDay)) t.triagePerDay = checkTriagePerDay(input.triagePerDay);
  keepTriagePerDay(t);
  t.report = input.report === undefined ? defaultReport(t, o.tz, o.now) : checkReport(input.report, kind);
  return t;
}

/** Apply a partial update; returns a new trigger. Changing what a watch looks at resets its baseline. */
export function applyUpdate(t: Trigger, patch: TriggerInput, o: { now: Date; tz: string }): Trigger {
  if (!patch || typeof patch !== "object") fail("noChanges", "Nothing to update");
  if (patch.kind !== undefined && patch.kind !== t.kind) fail("kindFixed", "The trigger kind cannot be changed: create a new trigger instead");
  const next: Trigger = { ...t, state: { ...t.state } };
  if (patch.name !== undefined) next.name = str(patch.name, "name", 120);
  if (patch.prompt !== undefined) next.prompt = str(patch.prompt, "prompt", 8000);
  if (patch.agent !== undefined || patch.agentId !== undefined) next.agentId = str(patch.agent ?? patch.agentId, "agent", 64);
  if (patch.maxRunsPerDay !== undefined) next.maxRunsPerDay = checkMaxRuns(patch.maxRunsPerDay);
  if (patch.skill !== undefined) {
    const skill = optStr(patch.skill, "skill", 64);
    if (skill) next.skill = skill;
    else {
      delete next.skill;
      // With no skill there is no script to run: the runs go to the agent again.
      if (patch.scriptRun === undefined) delete next.scriptRun;
    }
  }
  if (patch.scriptRun !== undefined) {
    const scriptRun = checkScriptRun(patch.scriptRun);
    if (scriptRun) next.scriptRun = scriptRun;
    else delete next.scriptRun;
  }
  scriptRunNeedsSkill(next);
  if (patch.enabled !== undefined) {
    if (typeof patch.enabled !== "boolean") fail("enabledBool", "enabled must be true or false");
    next.enabled = patch.enabled;
  }
  if (patch.report !== undefined) next.report = checkReport(patch.report, t.kind);
  switch (t.kind) {
    case "schedule":
      if (patch.cron !== undefined) {
        const e = cronError(patch.cron);
        if (e) failWith(e);
        next.cron = patch.cron.trim().replace(/\s+/g, " ");
      }
      break;
    case "once":
      if (patch.at !== undefined) {
        next.at = checkAt(patch.at, o.tz, o.now);
        next.state.done = false;
        if (patch.enabled === undefined) next.enabled = true;
      } else if (next.enabled && !t.enabled && t.state.done) fail("onceFired", "This one-time trigger has already fired: set a new time (at)");
      break;
    case "watch": {
      if (patch.url !== undefined) next.url = checkUrl(patch.url);
      if (patch.intervalMinutes !== undefined) next.intervalMinutes = checkInterval(patch.intervalMinutes);
      if (patch.selector !== undefined || patch.jsonPath !== undefined) {
        const target = checkWatchTarget(patch.selector === undefined ? t.selector : patch.selector, patch.jsonPath === undefined ? t.jsonPath : patch.jsonPath);
        next.selector = target.selector;
        next.jsonPath = target.jsonPath;
      }
      if (next.url !== t.url || next.selector !== t.selector || next.jsonPath !== t.jsonPath) {
        delete next.state.lastHash;
        delete next.state.lastValue;
        delete next.state.lastCheckedAt;
      }
      break;
    }
    case "heartbeat":
      if (patch.times !== undefined) next.times = checkTimes(patch.times);
      if (patch.weekdays !== undefined) next.weekdays = checkWeekdays(patch.weekdays);
      break;
    case "event":
    case "signal":
      break;
  }
  if (patch.on !== undefined) {
    const on = isUnset(patch.on) ? [] : checkOn(patch.on, t.kind);
    if (on.length) next.on = on;
    else delete next.on;
  }
  if (next.kind === "signal" && !next.on?.length) fail("signalNeedsOn", "A signal trigger needs at least one subscription (on) to a source other than time.cron, time.at, web.page or web.webhook");
  if (patch.batch !== undefined) {
    if (isUnset(patch.batch)) delete next.batch;
    else next.batch = checkBatch(patch.batch);
  }
  if (patch.script !== undefined) {
    if (isUnset(patch.script)) delete next.script;
    else next.script = checkScript(patch.script);
  }
  if (patch.triage !== undefined) {
    if (isUnset(patch.triage)) delete next.triage;
    else next.triage = checkTriage(patch.triage);
  }
  if (patch.ask !== undefined) {
    if (isUnset(patch.ask) || patch.ask === false) delete next.ask;
    else next.ask = checkAsk(patch.ask);
  }
  if (patch.triagePerDay !== undefined) {
    if (isUnset(patch.triagePerDay)) delete next.triagePerDay;
    else next.triagePerDay = checkTriagePerDay(patch.triagePerDay);
  }
  keepTriagePerDay(next);
  if (patch.verify !== undefined) {
    if (isUnset(patch.verify)) delete next.verify;
    else {
      if (t.kind !== "event") fail("verifyEventOnly", "verify applies only to webhook triggers (kind event)", { kind: t.kind });
      next.verify = checkVerify(patch.verify);
    }
  }
  next.updatedAt = o.now.toISOString();
  return next;
}
