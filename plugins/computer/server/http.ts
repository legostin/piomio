// The plugin's HTTP endpoint for its own UI (/api/plugins/computer/http/…, the person's signed-in app only):
//   GET  /limits                  each computer with the kinds of apps the person opened there
//   POST /limits {machine, kind, on}  flips one of a computer's switches (the settings section)
//   POST /ask {machine, how}      Done or Can't for an agent's request, from the live view
// These are the person's own presses. Agents change the switches only through computer_access, on a card.

import type { PluginHttpRequest, PluginHttpResponse } from "@piomio/plugin-sdk";
import type { ComputerLimits, ComputerOpen } from "@piomio/shared";
import { COMPUTER_ACCESS_VERSION, COMPUTER_OPEN } from "@piomio/shared";
import type { Asking } from "./asking.ts";
import { ToolError, type ComputerRef, type Engine } from "./engine.ts";

/**
 * A computer's switches for the settings section. `state`: "ok" (its `open` is what holds there), "offline", "old"
 * (its Piomio app has no switches yet) or "error" (it did not answer).
 */
export interface LimitsRow {
  id: string;
  name: string;
  state: "ok" | "offline" | "old" | "error";
  open: ComputerOpen[];
}

const kinds = (list: unknown): ComputerOpen[] => COMPUTER_OPEN.filter((k) => Array.isArray(list) && list.includes(k));

async function row(engine: Engine, c: ComputerRef): Promise<LimitsRow> {
  const base = { id: c.id, name: c.name, open: [] as ComputerOpen[] };
  if (!c.online) return { ...base, state: "offline" };
  if (c.computerUse.version < COMPUTER_ACCESS_VERSION) return { ...base, state: "old" };
  try {
    const l = await engine.call<ComputerLimits>(c.id, "limits.get", {}, undefined, 10_000);
    return { ...base, state: "ok", open: kinds(l?.open) };
  } catch {
    return { ...base, state: "error" };
  }
}

export function httpHandler(engine: Engine, asking: Asking): (req: PluginHttpRequest) => Promise<PluginHttpResponse> {
  const fail = (status: number, error: string, code?: string): PluginHttpResponse => ({ status, body: { error, ...(code ? { code } : {}) } });
  return async (req) => {
    // Nothing here is for the outside (/hooks/computer/…).
    if (req.public) return fail(404, "not found");
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
    try {
      if (req.method === "GET" && req.path === "/limits") {
        return { body: { computers: await Promise.all((await engine.computers()).map((c) => row(engine, c))) } };
      }
      if (req.method === "POST" && req.path === "/limits") {
        // One switch a call: the page's picture of the others may be old (an agent's card was answered meanwhile).
        const kind = COMPUTER_OPEN.find((k) => k === body.kind);
        if (typeof body.machine !== "string" || !kind || typeof body.on !== "boolean") return fail(400, `machine, kind (of ${COMPUTER_OPEN.join(", ")}) and on are required`);
        const c = (await engine.computers()).find((x) => x.id === body.machine);
        if (!c) return fail(404, "no such computer");
        if (!c.online) return fail(409, `${c.name} is offline`, "offline");
        if (c.computerUse.version < COMPUTER_ACCESS_VERSION) return fail(409, `the Piomio app on ${c.name} has no switches yet`, "old");
        const open = await engine.flip(c.id, kind, body.on);
        return { body: { id: c.id, name: c.name, state: "ok", open } satisfies LimitsRow };
      }
      if (req.method === "POST" && req.path === "/ask") {
        if (typeof body.machine !== "string" || (body.how !== "done" && body.how !== "cannot")) return fail(400, "machine and how (done or cannot) are required");
        await asking.finish(body.machine, body.how);
        return { body: { ok: true } };
      }
      return fail(404, "not found");
    } catch (e) {
      if (e instanceof ToolError) return fail(409, e.message, e.code);
      return fail(502, engine.words(e, { machineName: "the Mac", appName: "the app" }).message);
    }
  };
}
