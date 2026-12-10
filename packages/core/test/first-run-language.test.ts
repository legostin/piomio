// The first screen is in its reader's language: before the first run the hub has only its default language, and the
// page follows what /api/auth/state says, so that route answers with the reader's until the setup makes it the hub's.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freePort } from "@piomio/testkit";
import { Hub, loadConfig } from "../src/index.ts";

const fixtures = join(import.meta.dirname, "fixtures");

describe("the language of the first run", () => {
  let hub: Hub;
  let url = "";
  const lang = process.env.PIOMIO_LANG;

  const state = async (headers: Record<string, string> = {}) => (await (await fetch(`${url}/api/auth/state`, { headers })).json()) as { hasPassword: boolean; language: string };

  beforeAll(async () => {
    delete process.env.PIOMIO_LANG;
    const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    const config = loadConfig(
      { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" },
      { dataDir: mkdtempSync(join(tmpdir(), "piomio-first-run-")), builtinPluginsDirs: [join(fixtures, "plugins")], builtinAgentsDir: join(fixtures, "agents"), plugins: "none" },
    );
    hub = new Hub(config);
    await hub.start();
    url = config.publicUrl;
  });

  afterAll(async () => {
    await hub?.stop();
    if (lang === undefined) delete process.env.PIOMIO_LANG;
    else process.env.PIOMIO_LANG = lang;
  });

  it("is the reader's before the hub has one of its own", async () => {
    hub.settings.update({ language: "en" });
    expect(await state({ "accept-language": "ru-RU,ru;q=0.9,en;q=0.8" })).toMatchObject({ hasPassword: false, language: "ru" });
    // The page names the language it shows; a browser that names none gets the hub's default.
    expect((await state({ "x-piomio-locale": "en", "accept-language": "ru" })).language).toBe("en");
    expect((await state()).language).toBe("en");
  });

  it("stays the hub's when PIOMIO_LANG pins it", async () => {
    process.env.PIOMIO_LANG = "en";
    try {
      expect((await state({ "accept-language": "ru" })).language).toBe("en");
    } finally {
      delete process.env.PIOMIO_LANG;
    }
  });

  it("becomes the hub's with the setup, and the hub's is what every reader gets after it", async () => {
    const r = await fetch(`${url}/api/auth/setup`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: url, "x-piomio-locale": "ru" },
      body: JSON.stringify({ token: hub.auth.setupToken, password: "first-run-pass-1" }),
    });
    expect(r.status).toBe(200);
    expect(hub.settings.get().language).toBe("ru");
    expect(await state({ "accept-language": "en-US" })).toMatchObject({ hasPassword: true, language: "ru" });
  });
});
