// What the stdio bridge answers for one line from the brain, given a way to POST it to the hub. Kept apart from the
// process wiring (index.ts) so it can be tested.
//
// Every request the brain sends gets an answer with its own id, whatever the hub did: a harness waits for the answer to
// `initialize` and `tools/list` and, when none comes in time, starts the turn without the hub's tools and says nothing.
// That is how a remote session ended up "without its tools" when a hub was restarting or a standby answered 502.

export interface HubAnswer {
  status: number;
  text: string;
}

export type Post = (body: string) => Promise<HubAnswer>;

/** Requests that change nothing: sent again when the hub is briefly away (restarting, the lead moving). */
const SAFE = new Set(["initialize", "ping", "tools/list", "resources/list", "resources/templates/list", "prompts/list"]);

/** Network errors that mean the request never reached the hub: any request may be sent again. */
const NOT_SENT = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH"]);

/** Hub answers that mean "not now": a restart, a standby without a leader, a proxy in between. */
const BUSY = new Set([502, 503, 504]);

/** Waits between tries: about 15 s in all, longer than a hub restart or a leader change takes. */
export const RETRY_DELAYS_MS = [500, 1000, 2000, 4000, 8000];

type Id = string | number | null;

function isMessage(m: unknown): m is { jsonrpc: "2.0"; id?: Id } {
  if (!m || typeof m !== "object" || Array.isArray(m)) return false;
  const o = m as Record<string, unknown>;
  return o.jsonrpc === "2.0" && ("result" in o || "error" in o || "method" in o);
}

function error(id: Id, message: string, code = -32603): unknown {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

/** What the hub said, short, for an error the model may read. */
function said(text: string): string {
  try {
    const o = JSON.parse(text) as Record<string, unknown>;
    const m = o?.message ?? o?.error;
    if (typeof m === "string") return m.slice(0, 300);
  } catch {
    /* not JSON */
  }
  return text.trim().slice(0, 300);
}

/**
 * The messages to write back for one line. `sleep` waits between tries (tests pass a no-op). A notification (no id)
 * gets nothing back, as MCP wants.
 */
export async function answer(line: string, post: Post, sleep: (ms: number) => Promise<void>): Promise<unknown[]> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return [error(null, "Parse error", -32700)];
  }
  const single = !Array.isArray(parsed) && parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : undefined;
  const id: Id = single && (typeof single.id === "string" || typeof single.id === "number") ? single.id : null;
  const method = typeof single?.method === "string" ? single.method : "";
  const safe = SAFE.has(method) || method.startsWith("notifications/");

  let last = "";
  for (let attempt = 0; ; attempt++) {
    let r: HubAnswer | undefined;
    let retry = false;
    try {
      r = await post(line);
      retry = BUSY.has(r.status) && safe;
      if (!retry) return reply(r, id);
      last = `HTTP ${r.status}${said(r.text) ? `: ${said(r.text)}` : ""}`;
    } catch (e) {
      const code = (e as { code?: string })?.code ?? "";
      last = (e as Error)?.message ?? String(e);
      retry = safe || NOT_SENT.has(code);
    }
    if (!retry || attempt >= RETRY_DELAYS_MS.length) break;
    await sleep(RETRY_DELAYS_MS[attempt]!);
  }
  return id === null ? [] : [error(id, `piomio hub unreachable: ${last}`)];
}

/** The hub's answer as the brain should get it: its JSON-RPC messages, or an error that carries the request's id. */
function reply(r: HubAnswer, id: Id): unknown[] {
  if (r.status >= 400 && !r.text.trim()) return id === null ? [] : [error(id, `piomio hub: HTTP ${r.status}`)];
  if (r.status === 202 || !r.text.trim()) return [];
  let out: unknown;
  try {
    out = JSON.parse(r.text);
  } catch {
    // An event stream: its data lines are the messages.
    const data = r.text
      .split("\n")
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).trim())
      .filter(Boolean);
    const msgs = data.flatMap((d) => {
      try {
        return [JSON.parse(d)];
      } catch {
        return [];
      }
    });
    if (msgs.length) out = msgs.length === 1 ? msgs[0] : msgs;
    else return id === null ? [] : [error(id, `HTTP ${r.status}: ${said(r.text) || "no answer"}`)];
  }
  const msgs = (Array.isArray(out) ? out : [out]).filter(isMessage);
  // A request is answered only by a message with its id; anything else (an HTTP error's body, an id-less error) is
  // turned into one, or the brain waits for an answer that never comes.
  if (id !== null && !msgs.some((m) => "id" in m && m.id === id && !("method" in (m as object)))) {
    const why = r.status >= 400 ? `HTTP ${r.status}${said(r.text) ? `: ${said(r.text)}` : ""}` : "no answer for this request";
    return [...msgs.filter((m) => "id" in m && m.id !== null), error(id, `piomio hub: ${why}`)];
  }
  return msgs;
}
