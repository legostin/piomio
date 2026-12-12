// A project task that cannot start says why in the hub's language: the reason is kept with the task and shown as it
// is on its page and in its line of the chat, so English there on a Russian hub is English on the screen.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Task } from "@piomio/shared";
import { freePort } from "@piomio/testkit";
import { Hub, loadConfig } from "../src/index.ts";

const fixtures = join(import.meta.dirname, "fixtures");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("a project task that cannot start", () => {
  let hub: Hub;
  beforeAll(async () => {
    const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    const config = loadConfig(
      { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" },
      { dataDir: mkdtempSync(join(tmpdir(), "piomio-task-lang-")), builtinPluginsDirs: [join(fixtures, "plugins")], builtinAgentsDir: join(fixtures, "agents") },
    );
    hub = new Hub(config);
    await hub.start();
  }, 60_000);
  afterAll(async () => {
    await hub?.stop();
  });

  const failed = async (make: () => Task): Promise<Task> => {
    const t = make();
    hub.runner.scheduleTasks();
    for (let i = 0; i < 150; i++) {
      const now = hub.store.getTask(t.id)!;
      if (now.status === "failed") return now;
      await sleep(100);
    }
    throw new Error(`the task did not fail: ${hub.store.getTask(t.id)?.status}`);
  };
  const gone = () => hub.store.createTask({ agentId: "assistant", title: "Fix", goal: "Fix it", background: false, createdBy: "user", projectId: "p_gone" });

  it("keeps the reason in the hub's language", { timeout: 40_000 }, async () => {
    hub.settings.update({ language: "ru" });
    expect((await failed(gone)).error).toBe("Нет такого проекта");
    hub.settings.update({ language: "en" });
    expect((await failed(gone)).error).toBe("No such project");
  });
});
