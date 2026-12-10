// What the person did in an app of a Mac, as steps in words: a demonstration recorded on the Mac itself (the desktop
// app's teach bar), and what they do in an app while an agent works there (a hint for its next result). The steps'
// names are the ones computer_snapshot shows, so the agent reads a recording as it reads a window. Pure.

import type { ComputerStep, ComputerTarget } from "@piomio/shared";
import { actionLabel, lastTitle, pressNeedsSubmit } from "./guard.ts";

export interface Recording {
  id: string;
  /** "teach": the person showed a task on purpose; "takeover": they used the app while an agent worked in it. */
  kind: "teach" | "takeover";
  goal?: string;
  /** Who the demonstration is for. */
  agentId?: string;
  /** The computer's id, as computer_apps lists it, and its name. */
  machine: string;
  machineName: string;
  app: { id: string; name: string; version?: string };
  startedAt: number;
  endedAt: number;
  steps: ComputerStep[];
}

/** Two clicks on the same control this close together are one double click. */
const MULTI_CLICK_MS = 500;
const MAX_VALUE = 500;
/** The most steps of a takeover (what the Mac keeps per app, too). */
export const MAX_TAKEOVER_STEPS = 100;

const q = (s: string) => `«${s}»`;
const CONSEQUENCES = " — an action with consequences (computer_submit)";

function targetText(t: ComputerTarget): string {
  return t.name ? `${t.role} ${q(t.name)}` : t.role;
}

/** Steps that are not the person's actions: where they were, and what they said. */
export function isAction(s: ComputerStep): boolean {
  return s.kind !== "app" && s.kind !== "window" && s.kind !== "say";
}

/** One step in words, for the model. */
export function stepText(s: ComputerStep): string {
  switch (s.kind) {
    case "app":
      return `In ${s.name} (${s.app})${s.version ? `, version ${s.version}` : ""}`;
    case "window":
      return s.title ? `Window ${q(s.title)}` : "A window with no title";
    case "click": {
      const right = s.button === "right";
      const how = right ? "Right-clicked" : s.count === 2 ? "Double-clicked" : s.count > 2 ? `Clicked ${s.count} times on` : "Clicked";
      // What computer_click would refuse: the agent must take this step through computer_submit.
      return `${how} ${targetText(s.target)}${!right && pressNeedsSubmit(s.target.role, s.target.name) ? CONSEQUENCES : ""}`;
    }
    case "menu":
      return `Chose ${s.path.join(" > ")}${s.keys ? ` (${s.keys})` : ""}${actionLabel(lastTitle(s.path)) ? CONSEQUENCES : ""}`;
    case "type":
      if (s.secret) return `Typed a secret into ${targetText(s.target)} (not recorded)`;
      // Typed from the live view into a field nobody could name: it may hold a password, so no value is kept.
      if (s.value === undefined) return `Typed into ${targetText(s.target)} (what was typed was not kept)`;
      return `Typed ${q(s.value)} into ${targetText(s.target)}`;
    case "key":
      return `Pressed ${s.keys}${s.count > 1 ? ` ×${s.count}` : ""}${s.target ? ` in ${targetText(s.target)}` : ""}`;
    case "scroll":
      return s.count > 1 ? `Scrolled the window (×${s.count})` : "Scrolled the window";
    case "drag":
      return `Dragged ${s.from ? targetText(s.from) : "something"}${s.to ? ` onto ${targetText(s.to)}` : s.from ? "" : " in the window"}`;
    case "file":
      return `Answered the ${s.panel} panel${s.name ? `: ${q(s.name)}` : ""}`;
    case "highlight": {
      const controls = s.controls.length ? ` Controls there: ${s.controls.map(targetText).join(", ")}.` : "";
      return `Pointed at this place (look here): ${s.text ? q(s.text) : "(no text)"}.${controls}${s.image ? ` Picture: ${s.image}.` : ""}`;
    }
    case "say":
      return `The person said: "${s.text}"`;
  }
}

function clock(at: number): string {
  const d = new Date(at);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function lines(steps: ComputerStep[]): string {
  return steps.map((s, i) => `${i + 1}. ${stepText(s)}`).join("\n");
}

/** Steps as numbered lines in words, as a recording lists them. */
export const stepLines = lines;

/** The whole recording for the model (recording.md). */
export function toMarkdown(r: Recording): string {
  const minutes = Math.max(1, Math.round((r.endedAt - r.startedAt) / 60_000));
  const what = r.kind === "teach" ? `The person showed${r.goal ? ` how to: ${r.goal}` : " a task"}` : "The person used the app themselves";
  const where = `In ${r.app.name} (${r.app.id})${r.app.version ? ` ${r.app.version}` : ""} on ${r.machineName} (machine "${r.machine}")`;
  return [`# Recording ${r.id}`, "", `${what}. ${where}, ${clock(r.startedAt)}, ${minutes} min, ${r.steps.length} steps.`, "", lines(r.steps) || "(no steps)"].join("\n");
}

/** What the person did in the app while an agent waited (from `at` on), for the end of the agent's next result. */
export function hintText(steps: ComputerStep[], appName: string, at: number): string {
  return [
    `While you waited, the person did this in ${appName} (${clock(at)}):`,
    lines(steps),
    "If you follow a taught skill and this fixed a step of it, offer to update the skill when the task is done (hub_skill_save with replaces). The window has changed since your last look: take a new computer_snapshot before acting.",
  ].join("\n");
}

const same = (a: ComputerTarget | undefined, b: ComputerTarget | undefined) => !!a && !!b && a.role === b.role && a.name === b.name && !a.secure === !b.secure;

/**
 * Adds one input of the person to the steps so far, merged as the Mac's own recorder merges them: a second press is a
 * double click, the click that put the cursor into a field is part of typing there, Backspace takes a character back,
 * Tab is no step, a repeated key or wheel counts. Nothing beyond `max` steps.
 */
export function addStep(steps: ComputerStep[], step: ComputerStep, max = MAX_TAKEOVER_STEPS): void {
  const last = steps[steps.length - 1];
  let s = step;
  switch (s.kind) {
    case "click":
      if (!s.button && last?.kind === "click" && !last.button && same(last.target, s.target) && s.at - last.at < MULTI_CLICK_MS * last.count) {
        last.count = Math.max(last.count + 1, s.count);
        return;
      }
      break;
    case "type":
      if (last?.kind === "type" && same(last.target, s.target)) {
        if (!last.secret && last.value !== undefined && s.value !== undefined) last.value = (last.value + s.value).slice(0, MAX_VALUE);
        return;
      }
      if (last?.kind === "click" && last.count === 1 && !last.button && same(last.target, s.target)) {
        steps.pop();
        s = { ...s, at: last.at };
      }
      break;
    case "key": {
      const key = s.keys.split("+").pop();
      if (s.keys === "backspace" && last?.kind === "type") {
        if (!last.secret && last.value) {
          last.value = last.value.slice(0, -1);
          // Typing that left nothing in the field is no step.
          if (!last.value) steps.pop();
        }
        return;
      }
      // Moving between fields is not a step of its own.
      if (key === "tab") return;
      if (last?.kind === "key" && last.keys === s.keys && (same(last.target, s.target) || (!last.target && !s.target))) {
        last.count += s.count;
        return;
      }
      break;
    }
    case "scroll":
      if (last?.kind === "scroll") {
        last.count += s.count;
        return;
      }
      break;
  }
  if (steps.length >= max) return;
  steps.push(s.kind === "type" && s.value !== undefined ? { ...s, value: s.value.slice(0, MAX_VALUE) } : { ...s });
}
