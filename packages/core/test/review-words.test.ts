// The person's words in a task's chat while a review waits for them (projects/review-words.ts + the engine's
// personWrote): the quick model reads whether they accept, send back or only ask; without it, they send back.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Message, Project, WorkflowRun } from "@piomio/shared";
import { freePort } from "@piomio/testkit";
import { Hub, loadConfig } from "../src/index.ts";
import { parseWordsMeaning } from "../src/projects/review-words.ts";

const fixtures = join(import.meta.dirname, "fixtures");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const textOf = (m: Message) => m.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("");

async function until<T>(fn: () => T | undefined | false, what: string, timeoutMs = 30_000): Promise<T> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const v = fn();
    if (v) return v;
    await sleep(25);
  }
  throw new Error(`timed out waiting for ${what}`);
}

function repo(): string {
  const dir = join(realpathSync(mkdtempSync(join(tmpdir(), "owl-words-"))), "site");
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test");
  writeFileSync(join(dir, "README.md"), "hello\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "first");
  return dir;
}

describe("what the quick model reads in the person's words", () => {
  it("one of three words, any case and punctuation; anything else is unclear", () => {
    expect(parseWordsMeaning("accept")).toBe("accept");
    expect(parseWordsMeaning("SEND_BACK.")).toBe("send_back");
    expect(parseWordsMeaning(" question\n")).toBe("question");
    expect(parseWordsMeaning("maybe")).toBeUndefined();
    expect(parseWordsMeaning("accept or send_back")).toBeUndefined();
  });
});

describe("words in the task's chat at an open review", () => {
  let hub: Hub;
  let project: Project;
  const task = (id: string) => hub.store.getTask(id)!;
  const quickSays = (text: string | undefined) => {
    (hub.runner as any).d.quick = text === undefined ? undefined : { ask: async () => ({ text, ref: "x" }) };
  };
  /** A task waiting at its gate with the review open. */
  const atReview = async (title: string) => {
    const t = hub.runner.createTask({ agentId: "assistant", title, goal: "Fix it.", background: true, createdBy: "user", projectId: project.id, flow: hub.runner.flows.runFor(project, "Code then look") as WorkflowRun });
    const rid = await until(() => task(t.id).status === "waiting_input" && task(t.id).flow?.jobs.you?.reviewId, "the review");
    return { t: task(t.id), rid };
  };
  const said = (id: string) => hub.store.listMessages(task(id).conversationId, { limit: 200 }).map(textOf);

  beforeAll(async () => {
    const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    const config = loadConfig(
      { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" },
      { dataDir: mkdtempSync(join(tmpdir(), "owl-words-hub-")), builtinPluginsDirs: [join(fixtures, "plugins")], builtinAgentsDir: join(fixtures, "agents") },
    );
    hub = new Hub(config);
    await hub.start();
    await until(() => hub.brains.has("fake@local"), "the fake brain");
    project = await hub.projects.create({ name: "Site", machine: "local", path: repo(), agents: ["assistant"] });
    project = hub.projects.saveWorkflow(project.id, { name: "Code then look", maxRounds: 3, stages: [{ id: "code", nodes: [{ id: "code", kind: "code" }] }, { id: "you", nodes: [{ id: "you", kind: "gate" }] }] });
  }, 60_000);

  afterAll(async () => {
    await hub?.stop();
  });

  it("\"accept\": the review is accepted and the gate passes", async () => {
    const { t, rid } = await atReview("Words accept");
    quickSays("accept");
    await hub.runner.userMessage(t.conversationId, "ок, принимаю");
    await until(() => hub.reviews.get(rid)!.status === "accepted", "the acceptance");
    expect(hub.reviews.get(rid)).toMatchObject({ by: "user", note: "ок, принимаю" });
    await until(() => task(t.id).status === "done", "the end");
  }, 60_000);

  it("\"send_back\": the review is sent back, the person's words close the rework text", async () => {
    const { t, rid } = await atReview("Words send back");
    quickSays("send_back");
    await hub.runner.userMessage(t.conversationId, "кеш доделай");
    await until(() => hub.reviews.get(rid)!.status === "sent_back", "the send back");
    await until(() => said(t.id).some((x) => x.includes("checked your work and sent it back") && x.trimEnd().endsWith("On the whole: кеш доделай")), "the rework text");
    expect(task(t.id).flow!.round).toBe(1);
    await hub.runner.flows.act(t.id, "finish");
  }, 60_000);

  it("\"question\": the review stays open and the task's agent answers the words", async () => {
    const { t, rid } = await atReview("Words question");
    const result = task(t.id).result;
    expect(result).toBeTruthy();
    quickSays("question");
    await hub.runner.userMessage(t.conversationId, "а почему кеш так?");
    await until(() => said(t.id).some((x) => x.startsWith("fake") && x.includes("а почему кеш так?")), "the agent's answer");
    // The answer is talk at the gate, not the task's result (which ships as the commit message and the report).
    await until(() => !hub.runner.isRunning(t.conversationId), "the turn's end");
    expect(task(t.id).result).toBe(result);
    expect(hub.reviews.get(rid)!.status).toBe("open");
    expect(task(t.id).flow!.round).toBe(0);
    expect(task(t.id).flow!.jobs.you.status).toBe("waiting");
    await hub.runner.flows.act(t.id, "finish");
  }, 60_000);

  it("without a quick model the words send the work back (as at any gate)", async () => {
    const { t, rid } = await atReview("Words no model");
    quickSays(undefined);
    await hub.runner.userMessage(t.conversationId, "переделай");
    await until(() => hub.reviews.get(rid)!.status === "sent_back", "the send back");
    await hub.runner.flows.act(t.id, "finish");
  }, 60_000);
});
