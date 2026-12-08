// A workflow step as the person makes it: words ("Run the tests", "Проверь Кодексом", "Отправь и смержи"). Who does
// it (the node's kind) is picked from them here — a small deterministic matcher in English and Russian — and shown on
// the card as a badge the person can switch. The words live where the kind reads them: an agent's (code, review,
// agent) are its instruction, the others' are the step's name.

import { nodeThinks, nodeWrites, shipDefaults, type ShipOptions, type WorkflowNode, type WorkflowNodeKind } from "@piomio/shared/workflows";
import type { ThinkingChoice } from "@piomio/shared";

export interface StepGuess {
  kind: WorkflowNodeKind;
  /** run: the project's named commands the words mention, in the order they do. */
  commands?: string[];
  /** A thinking step's brain or model the words name ("Codex", "Opus"). */
  thinking?: ThinkingChoice;
  ship?: ShipOptions;
}

export interface StepProject {
  remote: boolean;
  run?: Record<string, string>;
}

const GATE = /спроси меня|я (сам[аи]? )?(посмотр|провер|реш|одобр|гля)|мо[её] (одобрен|согласи|да\b)|жди меня|ждать меня|с моего одобрения|ask me|\bi(?:'ll| will)? (look|check|decide|review|approve)|my (approval|ok|sign-off)|wait for me|\bapprov/;
const SHIP = /отправ|достав|запуш|\bпуш|\bpush|\bpr\b|\bmr\b|пулл? ?реквест|мерж? ?реквест|pull request|merge request|смерж|мерж|слей|\bmerge|\bship/;
/** Sending words that are about a message, not the work: "send the team a note in Telegram". */
const MESSAGE = /telegram|телеграм|slack|слак|почт|mail|письм|сообщени|message|notify|уведом|напиши команде|tell the team/;
const MERGE = /смерж|мерж(?! ?реквест)|слей|\bmerge(?! request)/;
const REQUEST = /\bpr\b|\bmr\b|реквест|pull request|merge request/;
/** Making something new: "write the tests" is an agent's job, not a script. */
const MAKING = /напиш|пиши|write|\badd\b|добав|созда|create|\bfix|почин|исправ|обнов|update/;
const REVIEW = /ревью|review|проверь код|посмотри код|вычитай|прочитай (код|изменени|дифф)|read the (code|change|diff)|check the code/;
const LOOK = /провер|посмотр|глян|check|look/;
const CODE = /напиши код|пиши код|write (the )?code|implement|реализ|внеси изменени|make the change|сделай задачу|do the task/;

/** Words for the project's usual commands, by their usual names. */
const COMMAND_WORDS: Record<string, RegExp> = {
  test: /\btests?\b|тест/,
  typecheck: /typecheck|type[- ]?check|\btypes\b|тип(ы|ов)|тайпчек/,
  lint: /\blint|линт/,
  build: /\bbuild|сборк|собер|собрать|собира/,
};

/** Brains and models the words may name, in the order they are checked. */
const BRAINS: Array<[RegExp, ThinkingChoice]> = [
  [/\bopus\b|опус/, { brain: "claude-code", model: "opus" }],
  [/\bsonnet\b|соннет|сонет/, { brain: "claude-code", model: "sonnet" }],
  [/\bhaiku\b|хайку/, { brain: "claude-code", model: "haiku" }],
  [/codex|кодекс/, { brain: "codex" }],
  [/claude|клод/, { brain: "claude-code" }],
  [/kimi|кими/, { brain: "kimi" }],
];

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The project's commands the words mention: by their usual words, or by name. */
function commandsIn(text: string, run: Record<string, string>): string[] {
  const found: Array<[number, string]> = [];
  for (const name of Object.keys(run)) {
    const re = COMMAND_WORDS[name] ?? new RegExp(`(^|[^\\p{L}\\p{N}])${escape(name.toLowerCase())}($|[^\\p{L}\\p{N}])`, "u");
    const m = re.exec(text);
    if (m) found.push([m.index, name]);
  }
  return found.sort((a, b) => a[0] - b[0]).map(([, n]) => n);
}

/** Who does a step described in these words. */
export function guessStep(words: string, project: StepProject): StepGuess {
  const text = words.toLowerCase().replace(/ё/g, "е");
  const brain = BRAINS.find(([re]) => re.test(text))?.[1];
  if (GATE.test(text)) return { kind: "gate" };
  if (SHIP.test(text) && !MESSAGE.test(text)) {
    const ship = shipDefaults(project.remote);
    // "Open a PR" without merging: the request stays for the person.
    if (project.remote && REQUEST.test(text) && !MERGE.test(text)) {
      ship.merge = false;
      delete ship.method;
    }
    return { kind: "ship", ship };
  }
  if (!MAKING.test(text)) {
    const commands = commandsIn(text, project.run ?? {});
    if (commands.length) return { kind: "run", commands };
  }
  const withBrain = (kind: WorkflowNodeKind): StepGuess => ({ kind, ...(brain ? { thinking: brain } : {}) });
  if (REVIEW.test(text) || (brain && LOOK.test(text) && !MAKING.test(text))) return withBrain("review");
  if (CODE.test(text)) return withBrain("code");
  return withBrain("agent");
}

/** A step's words: an agent's instruction, the others' name. */
export const stepWords = (n: WorkflowNode): string => ((nodeThinks(n.kind) ? n.prompt : n.title) ?? "").trim();

/** Where words go for a kind. */
export const wordsPatch = (kind: WorkflowNodeKind, words: string): Partial<WorkflowNode> => (nodeThinks(kind) ? { prompt: words } : { title: words });

/**
 * A new step from the person's words: its kind and settings. `writerBeside`: the stage already has a step that changes
 * the work, so a writing guess becomes a review (one writer per stage); `shipAllowed`: false where a ship cannot go
 * (beside other steps, or a second one), and a ship guess becomes an agent's job.
 */
export function stepFromWords(words: string, project: StepProject, opts: { writerBeside?: boolean; shipAllowed?: boolean } = {}): Omit<WorkflowNode, "id"> {
  const text = words.trim();
  let g = guessStep(text, project);
  if (g.kind === "ship" && opts.shipAllowed === false) g = { kind: "agent" };
  if (opts.writerBeside && nodeWrites(g.kind)) g = { ...g, kind: "review" };
  return {
    kind: g.kind,
    ...(text ? wordsPatch(g.kind, text) : {}),
    ...(g.commands ? { commands: g.commands } : {}),
    ...(g.thinking ? { thinking: g.thinking } : {}),
    ...(g.ship ? { ship: g.ship } : {}),
  };
}

/** The patch that makes a step another kind and keeps its words where the new kind reads them. */
export function switchKind(n: WorkflowNode, kind: WorkflowNodeKind, project: StepProject): Partial<WorkflowNode> {
  if (kind === n.kind) return {};
  const words = stepWords(n);
  const patch: Partial<WorkflowNode> = { kind };
  if (nodeThinks(kind) !== nodeThinks(n.kind)) {
    // The words move: from an agent's instruction to the step's name, or back.
    if (nodeThinks(kind)) Object.assign(patch, { prompt: words || undefined, title: undefined });
    else Object.assign(patch, { title: words || undefined });
  }
  if (kind === "run") {
    const guessed = commandsIn(words.toLowerCase(), project.run ?? {});
    const first = ["test", "typecheck", "lint", "build"].find((k) => project.run?.[k]) ?? Object.keys(project.run ?? {})[0];
    patch.commands = guessed.length ? guessed : first ? [first] : [];
  }
  if (kind === "ship") patch.ship = shipDefaults(project.remote);
  return patch;
}
