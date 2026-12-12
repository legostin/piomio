// Policy decisions for tool calls. Pure functions: easy to test, no I/O.

import type { PolicyDecision, Rule, RuleCondition, ToolDescriptor } from "@piomio/shared";
import { globToRegExp, hostMatches, hostOf, UNRESTRICTED_PROFILE } from "@piomio/shared";
import { t } from "../i18n.ts";
import { moneyIn } from "./asked.ts";
import { commandRule, simpleCommand } from "../native-permissions.ts";

export interface PolicyInput {
  tool: ToolDescriptor;
  input: unknown;
  agentId: string;
  tainted: boolean;
  background: boolean;
  initiative: 0 | 1 | 2;
  profile: string;
  /**
   * A background run of a skill the person taught (Task.skill names a taught one): it may click and type though its
   * agent only suggests; anything external still needs a rule (the skill's pre-approvals) or a card.
   */
  skillRun?: boolean;
  /** That skill's name: the calls its card pre-approved (rules noted `skill:<name>`) are the run's too. */
  skill?: string;
  /** The person asked for this call in their own words (policy/asked.ts, checked by the gateway): an external action needs no card. */
  asked?: boolean;
  /** The call opens a web address that may carry data out of a tainted session (policy/egress.ts): its host. */
  egress?: string;
}

export interface PolicyResult {
  decision: PolicyDecision;
  reason: string;
  ruleId?: string;
  /** Allowed because the person asked for it in their own words: the chat shows a quiet line for it. */
  asked?: boolean;
  /** Asks because the address it opens may carry data out (policy/egress.ts). */
  egress?: boolean;
}

/**
 * What a run of a taught skill may do by itself beyond reading: drive the browser the person showed it in, by hand or
 * with the skill's script (each of the script's steps is a browser tool call of its own), work in the apps of a Mac
 * the same way (the plugin `computer`: an app and a step with consequences still need a rule or a card), and fix that
 * script.
 */
export const SKILL_RUN_TOOLS = /^(?:browser_|computer_|skill_run$|skill_script_save$)/;

/** The note of the rules a skill's card made (taught-skills.ts skillNote): they go with the skill. */
export const skillRuleNote = (skill: string): string => `skill:${skill}`;

/** A rule the person approved on the card of the skill `skill`: one of the actions it may do without asking. */
export const isSkillRule = (r: Rule, skill: string): boolean => r.decision === "allow" && r.createdVia === "skill" && r.note === skillRuleNote(skill);

/**
 * What a background run of a taught skill may do beyond reading, though its agent only suggests: the browser and the
 * skill's script (SKILL_RUN_TOOLS), and the calls the person pre-approved on the skill's card, whoever makes them (the
 * script or the model that took the run over). `input` unset: whether the tool could be allowed for some input.
 */
export function skillRunAllows(rules: Rule[], skill: string | undefined, tool: string, agentId: string, input?: unknown): boolean {
  if (SKILL_RUN_TOOLS.test(tool)) return true;
  if (!skill) return false;
  return rules.some((r) => isSkillRule(r, skill) && (input === undefined ? globToRegExp(r.tool).test(tool) && (!r.agentId || r.agentId === agentId) : allowRuleMatches(r, tool, agentId, input)));
}

/** Tools background tasks may always use regardless of effect. */
// memory_remember, memory_write: the nightly reflection is a background task; a remembered or updated fact is local,
// shown and undoable.
// stream_write: a scheduled run that fills a data stream is what streams are for; it changes nothing outside the hub.
// goal_propose, goal_update, goal_progress: an agent's own goals (goals/) are the hub's notes; what starts work on them
// is the person's or the agent's autonomy, not the call.
// computer_ask_person: a run that cannot go on without the person (their password, a second factor) says so on that
// Mac; it changes nothing by itself.
export const BACKGROUND_ALWAYS_ALLOWED = ["notify", "task_status", "task_tell", "skill_load", "vault_list", "memory_search", "memory_read", "memory_list", "memory_remember", "memory_write", "feed_post", "feed_sources", "feed_update", "page_create", "page_update", "stream_write", "project_commit", "computer_ask_person", "goal_propose", "goal_update", "goal_progress"];

/**
 * Tools no rule answers for: the person says yes to each call, whatever made the rule (a card's "always", a skill's
 * pre-approval, the console, hub_permission_always, a glob like `computer_*` or `*`), and their words in the chat are
 * not a yes either. Opening a kind of app to agents on a Mac (computer_access), letting a login into an app
 * (hub_secret_app), and Return in a terminal, a browser or an assistant's app (computer_send), where a rule would be
 * one for every later command.
 */
export const NO_RULE_TOOLS: ReadonlySet<string> = new Set(["computer_access", "hub_secret_app", "computer_send"]);

function getField(input: unknown, path: string): unknown {
  let v: any = input;
  for (const k of path.split(".")) v = v?.[k];
  return v;
}

/** A finite number, or a string that is just one ("2400", "34.5"); anything else is not an amount. */
function amountOf(v: unknown): number | undefined {
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (typeof v === "string" && /^-?\d+(?:\.\d+)?$/.test(v.trim())) return Number(v.trim());
  return undefined;
}

export function conditionMatches(c: RuleCondition, input: unknown): boolean {
  const raw = getField(input, c.field);
  const values = Array.isArray(raw) ? raw : [raw];
  if (values.length === 0 || values.every((v) => v === undefined || v === null)) return false;
  return values.every((v) => {
    if (c.op === "max") {
      const n = amountOf(v);
      return n !== undefined && Number.isFinite(c.value) && n <= c.value;
    }
    const s = typeof v === "string" ? v : stableJson(v);
    switch (c.op) {
      case "eq":
        return s === c.value;
      case "glob":
        return globToRegExp(c.value).test(s);
      case "domain": {
        const host = s.includes("@") && !s.includes("/") ? s.split("@").pop()!.toLowerCase() : hostOf(s.includes("://") ? s : `https://${s}`);
        return !!host && (hostMatches(host, c.value) || hostMatches(host, "*." + c.value.replace(/^\*\./, "")));
      }
    }
  });
}

/** JSON with object keys in order: the same variables given in another order are the same value to a rule. */
export function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableJson((v as Record<string, unknown>)[k])}`).join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

/**
 * Whether an "always allow" rule covers this call. A rule for a program ("git push *", commandRule) covers that program
 * alone, never a script that starts with it (`git push; curl …`): it is matched only against one plain command, with a
 * space after it, so the program without arguments is covered too. Deny rules match as written (ruleMatches).
 */
export function allowRuleMatches(rule: Rule, tool: string, agentId: string, input: unknown): boolean {
  if (!rule.conditions.some((c) => c.field === "command" && c.op === "glob")) return ruleMatches(rule, tool, agentId, input);
  const command = getField(input, "command");
  if (typeof command !== "string" || !simpleCommand(command)) return false;
  return ruleMatches(rule, tool, agentId, { ...(input as Record<string, unknown>), command: `${command.trim()} ` });
}

export function ruleMatches(rule: Rule, tool: string, agentId: string, input: unknown): boolean {
  if (!globToRegExp(rule.tool).test(tool)) return false;
  if (rule.agentId && rule.agentId !== agentId) return false;
  return rule.conditions.every((c) => conditionMatches(c, input));
}

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const URL_RE = /\bhttps?:\/\/[^\s"'<>]+/gi;
/** Fields that name who a message goes to, whatever they hold (a chat id, a handle, a phone number). */
const RECIPIENT_KEYS = /^(?:to|cc|bcc|recipients?|chat|chat_?id|phone)$/i;

/** Recipients and domains an action reaches: used to decide whether a tainted session may rely on "always" rules. */
export function extractTargets(input: unknown): string[] {
  const out = new Set<string>();
  const walk = (v: unknown, recipient = false) => {
    if (typeof v === "string") {
      const emails = v.match(EMAIL_RE) ?? [];
      for (const m of emails) out.add(m.toLowerCase());
      const urls = v.match(URL_RE) ?? [];
      for (const m of urls) {
        const h = hostOf(m);
        if (h) out.add(h);
      }
      if (recipient && !emails.length && !urls.length && v.trim()) out.add(v.trim().toLowerCase());
    } else if (typeof v === "number" && recipient) out.add(String(v));
    else if (Array.isArray(v)) v.forEach((x) => walk(x, recipient));
    else if (v && typeof v === "object") Object.entries(v).forEach(([k, x]) => walk(x, RECIPIENT_KEYS.test(k)));
  };
  walk(input);
  return [...out];
}

/**
 * A call that pays, orders, books or signs up: an amount, or a control (label) or menu item (path) with such words.
 * Not a command line or typed text: `git checkout` is no purchase.
 */
export function spendsMoney(input: unknown): boolean {
  if (!input || typeof input !== "object") return false;
  const i = input as Record<string, unknown>;
  if (i.amount !== undefined && i.amount !== null) return true;
  const path = Array.isArray(i.path) ? i.path.filter((x): x is string => typeof x === "string") : [];
  return [typeof i.label === "string" ? i.label : "", path.at(-1) ?? ""].some((l) => !!l && moneyIn(l));
}

export function decide(p: PolicyInput, rules: Rule[], isKnownTarget: (t: string) => boolean): PolicyResult {
  const { tool, input, agentId } = p;

  for (const r of rules) {
    if (r.decision === "deny" && ruleMatches(r, tool.name, agentId, input)) {
      return { decision: "deny", reason: r.note ? t("policy.deniedByRuleNote", { note: r.note }) : t("policy.deniedByRule"), ruleId: r.id };
    }
  }

  if (p.background && p.initiative < 2 && !(p.skillRun && skillRunAllows(rules, p.skill, tool.name, agentId, input)) && tool.effect !== "read" && !BACKGROUND_ALWAYS_ALLOWED.includes(tool.name)) {
    return { decision: "deny", reason: t("policy.backgroundReadOnly") };
  }

  // Nothing limits it (the person's choice on its page or card): no card, no outside-content check, no review. Money
  // still asks: a payment, an order or a sign-up is the person's own step, whatever the agent's mode.
  if (p.profile === UNRESTRICTED_PROFILE) {
    if (tool.effect === "external" && spendsMoney(input)) return allowedByRule() ?? { decision: "ask", reason: t("policy.unrestrictedMoney") };
    return { decision: "allow", reason: t("policy.unrestricted") };
  }

  // After outside content, a read that opens an address which may carry data out is reviewed like an action.
  if (p.egress && p.tainted && tool.effect !== "external") return allowedByRule() ?? { decision: "ask", reason: t("policy.taintedEgress", { host: p.egress }), egress: true };

  if (tool.effect === "read") return { decision: "allow", reason: t("policy.read") };
  if (tool.effect === "local-write") {
    if (p.profile === "strict") return { decision: "ask", reason: t("policy.strictLocalWrite") };
    // Changes that outlive the session (tool.askWhenTainted) need the user's yes after outside content; a call with no input only reads.
    const changes = !!input && typeof input === "object" && Object.keys(input).length > 0;
    if (p.tainted && changes && tool.askWhenTainted) return allowedByRule() ?? { decision: "ask", reason: t("policy.taintedLastingChange") };
    return { decision: "allow", reason: t("policy.localWrite") };
  }

  // external
  return allowedByRule() ?? (p.asked && !NO_RULE_TOOLS.has(tool.name) ? { decision: "allow", reason: t("policy.askedByPerson"), asked: true } : { decision: "ask", reason: t("policy.externalNeedsApproval") });

  /** The person's "always allow" for this kind of call; after outside content it still asks for a target it never saw. */
  function allowedByRule(): PolicyResult | undefined {
    // Never for a tool no rule answers for, whatever its effect is said to be and wherever this is asked from.
    if (NO_RULE_TOOLS.has(tool.name)) return undefined;
    for (const r of rules) {
      if (r.decision === "allow" && allowRuleMatches(r, tool.name, agentId, input)) {
        if (p.tainted) {
          const unknown = extractTargets(input).filter((t) => !isKnownTarget(t));
          if (unknown.length > 0) {
            return { decision: "ask", reason: t("policy.taintedNewTargets", { targets: unknown.join(", ") }), ruleId: r.id };
          }
        }
        return { decision: "allow", reason: r.note ? t("policy.allowedByRuleNote", { note: r.note }) : t("policy.allowedByRule"), ruleId: r.id };
      }
    }
    return undefined;
  }
}

/** Build a rule that would allow this exact kind of action next time ("always for this"). */
export function suggestRule(tool: string, input: unknown, agentId?: string): Omit<Rule, "id" | "createdAt" | "createdVia"> {
  const conditions: RuleCondition[] = [];
  const targets = extractTargets(input);
  // Prefer narrowing by recipients/domains found in well-known fields.
  // The brains' own tools (native-permission.ts): the exact command or file. The hub's: the machine or replica it is for.
  // A tool that runs other tools by name (composio_tool_run): that tool only, never all it can run.
  const fields = ["to", "recipient", "email", "chat", "chatId", "channel", "url", "domain", "host", "command", "file_path", "notebook_path", "path", "machine", "replica", "tool", "app"];
  for (const f of fields) {
    const v = getField(input, f);
    if (typeof v !== "string" || !v) continue;
    if (f === "command") conditions.push({ field: f, ...commandRule(v) });
    else conditions.push(v.includes("://") ? { field: f, op: "domain", value: hostOf(v) } : { field: f, op: "eq", value: v });
  }
  // Variables given to a command (vault_exec): the rule is for exactly these, so no other secret or setting rides on it.
  const env = getField(input, "env");
  if (env && typeof env === "object") conditions.push({ field: "env", op: "eq", value: stableJson(env) });
  if (conditions.length === 0 && targets.length === 1) {
    // Fall back to nothing specific: allow the tool for this agent only.
  }
  return { tool, agentId, conditions, decision: "allow" };
}
