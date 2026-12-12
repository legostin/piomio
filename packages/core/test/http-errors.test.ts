// What a person reads when the hub answers a request with an error: a catalog message in the page's language. A
// failure that has no message of its own (the hub's internals: "Cannot read properties of undefined…") goes to the
// log, and the answer is one plain line; what the hub refused with its own words (a 4xx) stays as it is.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RpcCodes, RpcError } from "@piomio/shared";
import { freePort } from "@piomio/testkit";
import { Hub, loadConfig } from "../src/index.ts";
import { httpErrorText, LocalizedError } from "../src/i18n.ts";

const fixtures = join(import.meta.dirname, "fixtures");

describe("the words of an HTTP error", () => {
  it("are the catalog's, in the reader's language", () => {
    const e = new LocalizedError("machine.offline", { name: "box" }, 409);
    expect(e.message).toBe("box is offline");
    expect(httpErrorText(e, 409, "en")).toBe("box is offline");
    expect(httpErrorText(e, 409, "ru")).toBe("box не в сети");
  });

  it("are one plain line for a failure of the hub, whatever it threw", () => {
    const e = new TypeError("Cannot read properties of undefined (reading 'id')");
    expect(httpErrorText(e, 500, "en")).toBe("Something went wrong on the hub. The log has the details.");
    expect(httpErrorText(e, 500, "ru")).toBe("На хабе что-то пошло не так. Подробности в журнале.");
    expect(httpErrorText("boom", 502, "en")).toBe("Something went wrong on the hub. The log has the details.");
  });

  it("stay the hub's own for a request it refused", () => {
    expect(httpErrorText(new Error("CSRF token mismatch"), 403, "ru")).toBe("CSRF token mismatch");
    expect(httpErrorText(Object.assign(new Error("Body is not valid JSON"), { statusCode: 400 }), 400, "ru")).toBe("Body is not valid JSON");
  });

  it("are the other side's catalog message when a computer or a plugin answered with one", () => {
    const known = new RpcError(RpcCodes.Internal, "No such computer", { key: "machine.notFound", text: "No such computer" });
    expect(httpErrorText(known, 500, "ru")).toBe("Такого компьютера нет");
    const theirs = new RpcError(RpcCodes.Internal, "Board is full", { key: "kanban.full", text: "Доска заполнена" });
    expect(httpErrorText(theirs, 500, "ru")).toBe("Доска заполнена");
  });
});

describe("a failed request to the hub", () => {
  let hub: Hub;
  let port: number;
  let cookie: string;
  const get = (path: string, locale: string) => fetch(`http://127.0.0.1:${port}${path}`, { headers: { cookie, "x-piomio-locale": locale } });

  beforeAll(async () => {
    const [p, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    port = p;
    const env = { PIOMIO_PORT: String(port), PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), PIOMIO_DEVICES: "0", TZ: "UTC" };
    hub = new Hub(loadConfig(env, { dataDir: mkdtempSync(join(tmpdir(), "piomio-http-errors-")), builtinPluginsDir: join(fixtures, "plugins"), builtinAgentsDir: join(fixtures, "agents") }));
    await hub.start();
    cookie = `piomio_session=${hub.auth.createSession("main").token}`;
    const info = { os: "Ubuntu 24.04", hostname: "box", arch: "x64", nodeVersion: "v24.16.0", clis: [], allowedDirs: [] };
    hub.db.prepare("insert into machines(id, name, public_key, info, created_at) values (?,?,?,?,?)").run("mach_box", "box", Buffer.alloc(32, 7).toString("base64url"), JSON.stringify(info), "2026-11-01T10:00:00.000Z");
  }, 60_000);
  afterAll(async () => {
    await hub?.stop().catch(() => {});
  });

  it("says a computer is offline in the page's language", async () => {
    const ru = await get("/api/projects/folders?machine=mach_box", "ru");
    expect(ru.status).toBe(409);
    expect(await ru.json()).toEqual({ error: "box не в сети" });
    const en = await get("/api/projects/folders?machine=mach_box", "en");
    expect(await en.json()).toEqual({ error: "box is offline" });
  });

  it("answers a failure of its own with one plain line and writes the real one to the log", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = vi.spyOn(hub.store, "listConversations").mockImplementation(() => {
      throw new TypeError("Cannot read properties of undefined (reading 'id')");
    });
    try {
      const res = await get("/api/conversations", "ru");
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: "На хабе что-то пошло не так. Подробности в журнале." });
      expect(logged.mock.calls.some((c) => c[0] === "[http]" && /Cannot read properties/.test(String((c[1] as Error)?.message)))).toBe(true);
    } finally {
      broken.mockRestore();
      logged.mockRestore();
    }
  });

  it("keeps the words of a request it refused", async () => {
    const res = await fetch(`http://127.0.0.1:${port}/api/conversations`, { method: "POST", headers: { cookie, "content-type": "application/json", "x-piomio-locale": "ru" }, body: "{}" });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "CSRF token mismatch" });
  });
});
