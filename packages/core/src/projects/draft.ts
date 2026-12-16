// A workflow written from the person's words by the quick model (the builder's "Describe it" box): it answers in JSON,
// the hub checks the result with the same rules as a save, and asks once more with the problems when it broke them.

import type { Project, Workflow } from "@piomio/shared";
import { allRemote, validateWorkflow } from "@piomio/shared";
import type { QuickModel } from "../bare-ask.ts";
import { LocalizedError } from "../i18n.ts";
import { cleanWorkflow, problemsText } from "./index.ts";

/** How agents learn to write a workflow from the person's words (project_workflow_save's description). */
export const WORKFLOW_GUIDE =
  "A workflow is the pipeline every task of the project goes through: stages one after another, the nodes of a stage at the same time. Node kinds — agents, scripts, the person, delivery: " +
  "\"code\": an agent writes the change (the task's own agent and session; every rework round keeps its context); " +
  "\"review\": an agent reads the change and calls workflow_verdict pass / changes (back to the coder with notes) / fail — no verdict fails it; " +
  "\"agent\": any agent of the team does any job in words with all its tools (\"deploy to staging and check the form in the browser\", \"tell the team in Telegram what shipped, with the PR link\") — it may call workflow_verdict to fail or send back; " +
  "\"run\": a script — commands in the task's worktree, names from the project's run commands or literal ones (passes when each exits 0); " +
  "\"gate\": the person approves or sends it back (a gate opens a review page the worker fills: review_submit); " +
  "\"ship\": delivery — commit what's left, push, open or reuse the PR, wait for CI, merge, as its `ship` options say ({pr, waitCi, merge, method: squash|merge|rebase}; default the whole way with a remote, a local merge without one). " +
  "An agent node that only reads (research, analysis, a plan, a test plan) gets workspace: \"read\": it reads the project's folder and gets no worktree; one that writes (docs, a migration) leaves it out. " +
  "When a fix comes back, a node runs again only if what it looks at changed: put workspace: \"read\" on checks that only read; put `paths` (globs relative to the project folder, e.g. [\"content/ru/**\"]) on code/review/agent nodes that look at part of the change; put repeat: \"once\" on agent nodes that act outside the repository (an announcement) so they never run twice. An agent node that acts on the code (\"deploy to staging and check\") takes none of these: it always runs again on new code. " +
  "code/review/agent nodes take `agent` (any agent id of the team; default the task's), `thinking` ({brain, model, effort}, e.g. {\"brain\":\"claude-code\",\"model\":\"opus\",\"effort\":\"high\"} or {\"brain\":\"codex\"}) and `prompt` (the job in the person's words); each agent node gets what earlier nodes did. " +
  "Any node: `title` (the person's name for it), `allowFailure` (red but the stage passes), `onFail` (a stage id to go back to, or \"stop\"; default: back to the nearest code stage — a failure means rework), `machine` (the computer the node runs on, a name or id as task_agents lists them; default the project's — another one gets the code through the repository's remote, so it needs one). " +
  "Rules: ids [a-z0-9-] unique; at most one code/agent node per stage; ship alone in its stage and only once; PR and CI need a remote, CI needs the PR; 1–12 stages, 1–4 nodes each; maxRounds 1–10 (patience with a failure that does not move: a node failing the same way after maxRounds fixes stops for the person; one whose failures keep changing goes on up to 3 × maxRounds; conflicts, the computer's failures and flaky checks are handled by the hub and count for nothing). " +
  "Example, \"Opus codes, Codex reviews, then PR, CI and merge\": {\"name\":\"Code + review + ship\",\"maxRounds\":3,\"stages\":[{\"id\":\"code\",\"nodes\":[{\"id\":\"code\",\"kind\":\"code\",\"thinking\":{\"brain\":\"claude-code\",\"model\":\"opus\",\"effort\":\"high\"}}]},{\"id\":\"review\",\"nodes\":[{\"id\":\"review\",\"kind\":\"review\",\"thinking\":{\"brain\":\"codex\"}}]},{\"id\":\"ship\",\"nodes\":[{\"id\":\"ship\",\"kind\":\"ship\",\"ship\":{\"pr\":true,\"waitCi\":true,\"merge\":true,\"method\":\"squash\"}}]}]}.";


export interface DraftContext {
  /** Brain ids the hub has (claude-code, codex, …). */
  brains: string[];
  /** The team: id and name. */
  agents: Array<{ id: string; name: string }>;
}

const SYSTEM =
  "You write a project workflow for Piomio from the person's words. Answer with one JSON object only, no prose around it: " +
  '{"workflow": <the workflow>, "said": "<one short sentence to the person, in their language, about what you made>"}.';

/** The first JSON object in a model's answer. */
function jsonOf(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("no JSON in the answer");
  return JSON.parse(text.slice(start, end + 1));
}

/** {workflow, said?}: valid for the project, not saved. Throws workflow.draftFailed or workflow.noQuickModel. */
export async function draftWorkflow(model: QuickModel, p: Pick<Project, "name" | "remote" | "machine" | "run" | "baseBranch" | "repos" | "meta">, text: string, c: DraftContext, current?: unknown): Promise<{ workflow: Workflow; said?: string }> {
  const facts = [
    `Project: ${p.name}; ${p.remote ? "has a remote (PR and CI possible)" : "no remote (no PR or CI; ship merges locally)"}.`,
    `Its run commands (names a run node may use): ${Object.entries(p.run ?? {}).map(([k, v]) => `${k} = ${v}`).join("; ") || "none"}.`,
    `Brains on the hub (thinking.brain): ${c.brains.join(", ") || "none"}.`,
    `Agents (node.agent): ${c.agents.map((a) => `${a.id} (${a.name})`).join(", ")}.`,
    ...(current ? [`The workflow now (change it as asked, keep the rest): ${JSON.stringify(current)}`] : []),
    "",
    "The person says:",
    text.trim().slice(0, 4000),
  ].join("\n");
  let prompt = facts;
  let problems = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    let answer: string;
    try {
      answer = (await model.ask(prompt, { system: `${SYSTEM}\n\n${WORKFLOW_GUIDE}` })).text;
    } catch (e) {
      if (/no quick model/i.test((e as Error).message)) throw new LocalizedError("workflow.noQuickModel", undefined, 503);
      throw e;
    }
    try {
      const o = jsonOf(answer) as { workflow?: unknown; said?: unknown };
      const w = cleanWorkflow(o.workflow ?? o);
      if (!w.name) w.name = "Workflow";
      const found = validateWorkflow(w, { remote: p.remote, allRemote: allRemote(p), machine: p.machine });
      if (!found.length) return { workflow: w, ...(typeof o.said === "string" && o.said.trim() ? { said: o.said.trim().slice(0, 500) } : {}) };
      problems = problemsText(found);
    } catch (e) {
      problems = (e as Error).message;
    }
    prompt = `${facts}\n\nYour last answer broke these rules: ${problems}. Answer again with the fixed JSON.`;
  }
  throw new LocalizedError("workflow.draftFailed", { problems }, 422);
}
