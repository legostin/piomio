import { describe, expect, it } from "vitest";
import type { WorkflowNode } from "@piomio/shared/workflows";
import { guessStep, stepFromWords, stepWords, switchKind } from "./step-words";

const project = { remote: true, run: { test: "npm test", lint: "npm run lint", typecheck: "npm run typecheck", build: "npm run build", e2e: "npx playwright test" } };
const kind = (w: string, p = project) => guessStep(w, p).kind;

describe("guessStep", () => {
  it("runs the project's commands the words name, in their order", () => {
    expect(guessStep("Run the tests", project)).toEqual({ kind: "run", commands: ["test"] });
    expect(guessStep("Прогони тесты", project)).toEqual({ kind: "run", commands: ["test"] });
    expect(guessStep("lint, then build", project)).toEqual({ kind: "run", commands: ["lint", "build"] });
    expect(guessStep("Собери и проверь типы", project)).toEqual({ kind: "run", commands: ["build", "typecheck"] });
    expect(guessStep("run e2e", project)).toEqual({ kind: "run", commands: ["e2e"] });
  });

  it("leaves test words to an agent when the project has no such command or the words make something", () => {
    expect(guessStep("Run the tests", { remote: true, run: {} }).kind).toBe("agent");
    expect(kind("Write the tests first", project)).toBe("agent");
    expect(kind("Напиши тесты", project)).toBe("agent");
  });

  it("ships on delivery words, a PR without merging when merge is not said", () => {
    expect(guessStep("Отправь и смержи", project)).toEqual({ kind: "ship", ship: { pr: true, waitCi: true, merge: true, method: "squash" } });
    expect(guessStep("Push and merge", project).kind).toBe("ship");
    expect(guessStep("Open a PR", project)).toEqual({ kind: "ship", ship: { pr: true, waitCi: true, merge: false } });
    expect(guessStep("Открой MR", project).ship?.merge).toBe(false);
    expect(guessStep("Ship it", { remote: false })).toEqual({ kind: "ship", ship: { pr: false, waitCi: false, merge: true } });
  });

  it("does not take a message for delivery", () => {
    expect(kind("Отправь команде сообщение в Telegram", project)).toBe("agent");
    expect(kind("Send a note to Slack", project)).toBe("agent");
  });

  it("asks the person on their words", () => {
    expect(kind("Спроси меня", project)).toBe("gate");
    expect(kind("Я посмотрю сам", project)).toBe("gate");
    expect(kind("ask me before shipping", project)).toBe("gate");
    expect(kind("Needs my approval", project)).toBe("gate");
  });

  it("reviews on review words or a brain asked to check", () => {
    expect(guessStep("Проверь Кодексом", project)).toEqual({ kind: "review", thinking: { brain: "codex" } });
    expect(guessStep("Code review with Opus", project)).toEqual({ kind: "review", thinking: { brain: "claude-code", model: "opus" } });
    expect(kind("Ревью", project)).toBe("review");
    expect(kind("check the code for security issues", project)).toBe("review");
  });

  it("writes code on coding words, else any job for an agent", () => {
    expect(kind("Write the code", project)).toBe("code");
    expect(kind("Реализуй задачу", project)).toBe("code");
    expect(kind("Проверь стейджинг в браузере", project)).toBe("agent");
    expect(guessStep("Deploy to staging with Kimi", project)).toEqual({ kind: "agent", thinking: { brain: "kimi" } });
    expect(kind("", project)).toBe("agent");
  });
});

describe("stepFromWords", () => {
  it("puts an agent's words in its instruction and the others' in the name", () => {
    expect(stepFromWords("Check the changed pages for accessibility", project)).toEqual({ kind: "agent", prompt: "Check the changed pages for accessibility" });
    expect(stepFromWords("Run the tests", project)).toEqual({ kind: "run", title: "Run the tests", commands: ["test"] });
  });

  it("makes a writer beside a writer a review, and a ship where none may go an agent's job", () => {
    expect(stepFromWords("Write the code", project, { writerBeside: true }).kind).toBe("review");
    expect(stepFromWords("Push and merge", project, { shipAllowed: false })).toEqual({ kind: "agent", prompt: "Push and merge" });
  });
});

describe("switchKind", () => {
  const agent: WorkflowNode = { id: "a", kind: "agent", prompt: "Run the tests and the build" };

  it("moves the words where the new kind reads them, with its settings", () => {
    expect(switchKind(agent, "run", project)).toEqual({ kind: "run", title: "Run the tests and the build", commands: ["test", "build"] });
    expect(switchKind(agent, "review", project)).toEqual({ kind: "review" });
    expect(switchKind({ id: "s", kind: "ship", title: "Deliver" }, "agent", project)).toEqual({ kind: "agent", prompt: "Deliver", title: undefined });
    expect(switchKind({ id: "g", kind: "gate" }, "ship", project)).toEqual({ kind: "ship", title: undefined, ship: { pr: true, waitCi: true, merge: true, method: "squash" } });
  });

  it("reads a step's words from where its kind keeps them", () => {
    expect(stepWords(agent)).toBe("Run the tests and the build");
    expect(stepWords({ id: "r", kind: "run", title: " Tests ", commands: ["test"] })).toBe("Tests");
    expect(stepWords({ id: "c", kind: "code" })).toBe("");
  });
});
