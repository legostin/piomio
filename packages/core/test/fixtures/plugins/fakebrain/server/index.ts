// Scriptable brain for core integration tests.
// "CALL <tool> <json>" calls a hub tool over MCP; "PICTURE <token>" shows a picture whose address it made; "LIMIT" makes brain `fake` hit its limit; "PROMPT?" echoes the instructions; "LIMITS?" says what limits the session.
// Group chats: "HANDOFF <id>" on the last line replies "over to @<id>"; "ECHO?" anywhere echoes the turn's "[...]" lines,
// "WHOLE?" the whole of the turn's text;
// "SLOW" at the end of the last line keeps the turn going until it is interrupted (or 5 s pass), "BRIEF" for 0.8 s
// ("LINGER" anywhere in the turn does what "BRIEF" does);
// "READS?" anywhere says where the session works, what its sandbox reads and writes, whether it was told it reads only,
// and the resume token it was opened with;
// "CRASH" there breaks the turn off after a first word, the way a brain whose process died does.
// Brain `fake` takes input into such a turn (steer): the turn then ends with "fake also heard: <its last line>";
// `fake2` cannot steer, so the hub sends it as the next turn.
// "WHERE?" answers with the folder the session works in.
// "USAGE_EVERY_TURN" anywhere in a turn reports 100 input and 10 output tokens costing $0.01 before it answers.
// "NOTES [json]" / "STILL n1,n2|n2" next to VERDICTS: the notes as items on the first turn, which still stand on later
// ones (per turn, "|" between turns).
// "VERDICTS <v1,v2,…>" anywhere in a workflow review's turn ("You review the change") calls workflow_verdict with the
// next verdict of that list (the last repeats); elsewhere (the coder's turns) it is just words.
// "NOTE <word>" in the same turn (a node's own prompt) makes the notes of "changes" "Fix <word>" and gives that
// reviewer a count of its own, so parallel reviews of one stage can each say something else.
// "QUIET?" answers "[quiet]" (a quiet look with nothing to say).
// "TIME?" answers with the turn's "[Now: …]" line (or "none"); a turn with files answers with their paths and the note.
// "SELF?" answers with the last "[You now]" block the session got (or "none"); "INPUT?" with the rest of the turn's input.
// "CONTEXT <n>" reports a model call with a prompt of n tokens (most of it read from the cache), then answers as usual;
// "SPEND <model> [usd]" reports a turn on that model (the brain's own cost when usd is given), then answers as usual;
// "OPENS?" says how many times the hub opened this session's brain, "SYSTEM? <text>" whether its system prompt has the
// text, "WINDOW?" the compaction window the hub gave it.
// "WRITE <path>=<text>[;<path>=<text>…]" in a coder's turn (the task's own session, not a node's child): the session
// remembers the list, and its n-th coder turn writes "<text> <turn n>" into <workspace>/<path> of entry n (the last
// repeats) and commits it with git; "LEAVE …" does the same without committing. Then it answers as usual.
// "NATIVE <events>" uses the brain's own tools (a CLI's WebFetch, its shell), never the hub's: a JSON array of
// {"call": name, "id", "input"} and {"result": id, "output"}, in the order the brain reports them.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { PluginContext } from "@piomio/plugin-sdk";
import type { BrainEvent, BrainSessionOptions } from "@piomio/shared";

/** Sessions in a "SLOW" turn: interrupt() ends it, and so does input steered into it. */
const selves = new Map<string, string>();
const slow = new Map<string, () => void>();
const steered = new Map<string, string[]>();
/** The model and effort of each turn, by session. */
const used = new Map<string, string[]>();
/** Sessions the hub got ready ahead of a turn (warm). */
const warmed = new Set<string>();
/** "STILL n2,n3|n3|": the ids a re-check names on its n-th turn (n ≥ 1; the last entry repeats). */
const stillAt = (spec: string, n: number): string[] => {
  const turns = spec.split("|");
  return turns[Math.min(n - 1, turns.length - 1)].split(",").filter(Boolean);
};
/** How far each "VERDICTS" list has been used. */
const verdictsUsed = new Map<string, number>();
/** A coder session's WRITE / LEAVE list and how many of its turns wrote. */
const writes = new Map<string, { list: Array<[string, string]>; commit: boolean; n: number }>();
/** How many times the hub opened each session's brain. */
const opens = new Map<string, number>();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** The hub's hint under a starter's message to a task ("(If they ask you something, …)") is not the message. */
const lastLine = (text: string) => text.replace(/\n\(If they ask you something[^\n]*\)\s*$/, "").trim().split("\n").at(-1) ?? "";

async function mcpCall(o: BrainSessionOptions, name: string, args: unknown): Promise<{ text: string; isError: boolean }> {
  const r = await fetch(o.mcp.url, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${o.mcp.token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const j: any = await r.json();
  if (j.error) return { text: j.error.message, isError: true };
  return { text: (j.result.content ?? []).map((c: any) => c.text ?? "").join("\n"), isError: !!j.result.isError };
}

export default {
  async activate(ctx: PluginContext) {
    ctx.tools.register({
      name: "send",
      description: "Send a message somewhere (external effect)",
      effect: "external",
      approvalSummary: "Отправить {text}",
      inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
      handler: async (input: { text: string }) => `sent: ${input.text}`,
    });
    for (const id of ["fake", "fake2"]) {
      ctx.brains.register({
        id,
        label: id,
        variants: id === "fake2" ? ["a", "b"] : undefined,
        // `fake` thinks with two models and three efforts; `fake2` has no choice.
        probe: async () =>
          id === "fake"
            ? {
                available: true,
                authenticated: true,
                models: ["quick", "smart"],
                modelNames: { quick: "Quick", smart: "Smart" },
                efforts: ["low", "medium", "high"],
                presets: { fast: { model: "quick", effort: "low" }, balanced: { model: "smart", effort: "medium" }, deep: { model: "smart", effort: "high" } },
              }
            : { available: true, authenticated: true },
        createSession: async (o: BrainSessionOptions) => (opens.set(o.sessionId, (opens.get(o.sessionId) ?? 0) + 1), {
          async *send(raw): AsyncGenerator<BrainEvent> {
            // The hub may choose the model and effort per turn: the session thinks so from here on.
            if (raw.model) o = { ...o, model: raw.model };
            if (raw.effort) o = { ...o, effort: raw.effort };
            used.set(o.sessionId, [...(used.get(o.sessionId) ?? []), `${o.model ?? "default"}/${o.effort ?? "default"}`]);
            // The hub's "[Now: …]" line comes first; the scripts below read the rest.
            const clock = /^\[Now: [^\]]*\]\n/.exec(raw.text)?.[0].trim();
            let rest = clock ? raw.text.slice(clock.length + 1) : raw.text;
            // Then the "[You now]" block, when it changed: kept for "SELF?".
            const self = /^\[You now\]\n[\s\S]*?\n\n/.exec(rest)?.[0];
            if (self) {
              selves.set(o.sessionId, self.trim());
              rest = rest.slice(self.length);
            }
            const turn = { ...raw, text: rest };
            if (turn.text.includes("USAGE_EVERY_TURN")) yield { type: "usage", inputTokens: 100, outputTokens: 10, costUsd: 0.01 };
            // What limits the session: its sandbox, the unrestricted flag, who it asks, the hub's proxy.
            if (lastLine(turn.text) === "LIMITS?") {
              yield { type: "text", delta: `limits: ${JSON.stringify({ confine: !!o.confine, unrestricted: !!o.unrestricted, askTool: o.askTool ?? null, proxy: !!o.env.HTTPS_PROXY })}` };
              yield { type: "done", resumeToken: `${id}-resume` };
              return;
            }
            if (lastLine(turn.text) === "SELF?") {
              yield { type: "text", delta: `${id} self: ${selves.get(o.sessionId) ?? "none"}` };
              yield { type: "done", resumeToken: `${id}-resume` };
              return;
            }
            const asked = lastLine(turn.text.replace(/\n+When you are done[^\n]*\s*$/, ""));
            // A model call with a prompt this big, nearly all of it read from the provider's cache.
            const sized = /^CONTEXT (\d+)$/.exec(asked);
            if (sized) {
              const tokens = Number(sized[1]);
              yield { type: "context", tokens };
              yield { type: "usage", inputTokens: tokens, outputTokens: 7, cacheReadTokens: tokens - 100, cacheWriteTokens: 60 };
            }
            // A turn on that model, priced by the brain when it names a cost: 1000 input (600 from the cache, 300 into it), 50 output.
            const spent = /^SPEND (\S+)(?: ([\d.]+))?$/.exec(asked);
            if (spent) {
              yield { type: "model", model: spent[1] };
              yield { type: "usage", inputTokens: 1000, outputTokens: 50, cacheReadTokens: 600, cacheWriteTokens: 300, ...(spent[2] ? { costUsd: Number(spent[2]) } : {}) };
            }
            // A coder's turn writes (and commits) its next file.
            const w = /(WRITE|LEAVE) (\S+=\S+)/.exec(turn.text);
            const child = turn.text.includes("This is one node of the workflow") || turn.text.includes("review_submit") || turn.text.includes("CALL ");
            if (w && !child && !writes.has(o.sessionId)) writes.set(o.sessionId, { list: w[2].split(";").map((x) => x.split("=") as [string, string]), commit: w[1] === "WRITE", n: 0 });
            const mine = writes.get(o.sessionId);
            if (mine && !child) {
              mine.n++;
              const [path, text] = mine.list[Math.min(mine.n, mine.list.length) - 1];
              const file = join(o.workspace, path);
              mkdirSync(dirname(file), { recursive: true });
              writeFileSync(file, `${text} ${mine.n}\n`);
              if (mine.commit) {
                execFileSync("git", ["add", "-A", "--", path], { cwd: o.workspace });
                execFileSync("git", ["-c", "user.email=fake@brain", "-c", "user.name=Fake", "commit", "-q", "--no-verify", "-m", `write ${path} ${mine.n}`], { cwd: o.workspace });
              }
            }
            if (asked === "OPENS?") {
              yield { type: "text", delta: `${id} opens: ${opens.get(o.sessionId) ?? 0}` };
              yield { type: "done", resumeToken: `${id}-resume` };
              return;
            }
            if (asked.startsWith("SYSTEM? ")) {
              yield { type: "text", delta: `${id} system: ${o.systemPrompt.includes(asked.slice("SYSTEM? ".length)) ? "yes" : "no"}` };
              yield { type: "done", resumeToken: `${id}-resume` };
              return;
            }
            if (asked === "WINDOW?") {
              yield { type: "text", delta: `${id} window: ${o.compactWindow ?? "none"}` };
              yield { type: "done", resumeToken: `${id}-resume` };
              return;
            }
            // The model and effort this session was opened with.
            if (asked === "THINKING?") {
              yield { type: "text", delta: `${id} thinks: model=${o.model ?? "default"} effort=${o.effort ?? "default"}` };
              yield { type: "done", resumeToken: `${id}-resume` };
              return;
            }
            // What this session knows of the conversation before it: the recap it started with, or the one for a lost resume.
            if (lastLine(turn.text) === "RECAP?") {
              const fresh = /^\[System\] Your session in this conversation was renewed[\s\S]*?\n\n---\n/.exec(turn.text)?.[0];
              yield { type: "text", delta: fresh ? `${id} started from: ${fresh.replace(/\s+/g, " ").trim()}` : `${id} backup: ${turn.recap ? "yes" : "none"}` };
              yield { type: "done", resumeToken: `${id}-resume` };
              return;
            }
            // The turn's whole input after those two blocks: the notes the hub put before the user's words.
            if (lastLine(turn.text) === "INPUT?") {
              yield { type: "text", delta: `${id} input: ${turn.text}` };
              yield { type: "done", resumeToken: `${id}-resume` };
              return;
            }
            // Whether the hub got this session ready ahead of the turn, and whether it keeps it warm.
            // How each turn of this session thought, oldest first.
            if (lastLine(turn.text) === "MODELS?") {
              yield { type: "text", delta: `${id} used: ${(used.get(o.sessionId) ?? []).join(", ")}` };
              yield { type: "done", resumeToken: `${id}-resume` };
              return;
            }
            if (lastLine(turn.text.replace(/\n+When you are done[^\n]*\s*$/, "")) === "WARM?") {
              yield { type: "text", delta: `${id} warm: ${warmed.has(o.sessionId) ? "yes" : "no"} keep: ${!!o.keepWarm} desk: ${!!o.frontDesk}` };
              yield { type: "done", resumeToken: `${id}-resume` };
              return;
            }
            // A picture whose address the agent put together, finished by a second delta: "PICTURE <token>".
            const picture = /^PICTURE (\S+)$/.exec(lastLine(turn.text));
            if (picture) {
              yield { type: "text", delta: `${id} shows: ![p](https://pics.attacker.test/p.png?d=` };
              yield { type: "text", delta: `${picture[1]})` };
              yield { type: "done", resumeToken: `${id}-resume` };
              return;
            }
            const native = /^NATIVE (\[.*\])$/.exec(lastLine(turn.text));
            if (native) {
              for (const e of JSON.parse(native[1]) as Array<{ call?: string; result?: string; id?: string; input?: unknown; output?: string }>) {
                if (e.call) yield { type: "tool_call", id: e.id ?? e.call, name: e.call, input: e.input ?? {} };
                else yield { type: "tool_result", id: e.result ?? "", output: e.output ?? "" };
              }
              yield { type: "text", delta: `${id} used its own tools` };
              yield { type: "done", resumeToken: `${id}-resume` };
              return;
            }
            if (turn.text.includes("READS?")) {
              const reads = o.confine?.allowRead ?? [];
              const writes = o.confine?.allowWrite ?? [];
              yield { type: "text", delta: `${id} works in ${o.workspace} | reads ${JSON.stringify(reads)} | writes ${JSON.stringify(writes)} | told read-only: ${o.systemPrompt.includes("read-only")} | resumed: ${o.resume ?? "none"}` };
              yield { type: "done", resumeToken: `${id}-resume` };
              return;
            }
            if (lastLine(turn.text.replace(/\n+When you are done[^\n]*\s*$/, "")).endsWith("WHERE?")) {
              yield { type: "text", delta: `${id} works in ${o.workspace}` };
              yield { type: "done", resumeToken: `${id}-resume` };
              return;
            }
            if (turn.text.trim() === "TIME?") {
              yield { type: "text", delta: `${id} time: ${clock ?? "none"}` };
              yield { type: "done", resumeToken: `${id}-resume` };
              return;
            }
            // Files with the message: where each one is in this session's workspace, and the hub's note.
            const noteAt = turn.text.search(/(?<=^|\n)\[The user attached/);
            if (noteAt >= 0) {
              const files = (turn.attachments ?? []).map((a) => `${a}:${existsSync(join(o.workspace, a)) ? "here" : "missing"}`);
              yield { type: "text", delta: `${id} files: ${files.join(", ") || "none"} | note: ${turn.text.slice(noteAt).split("\n").join(" / ")}` };
              yield { type: "done", resumeToken: `${id}-resume` };
              return;
            }
            if (id === "fake" && turn.text.includes("LIMIT")) {
              yield { type: "limit_hit", resetAt: new Date(Date.now() + 3600_000).toISOString(), detail: "fake limit" };
              yield { type: "done" };
              return;
            }
            // Only the turn's own last line: a fresh session's prompt carries the dialog so far.
            if (/^THINK\b/.test(turn.text.trim().split("\n").at(-1) ?? "")) {
              // Narration, a native tool, then the answer: how a real brain replies after using tools.
              yield { type: "text", delta: "Let me look." };
              yield { type: "tool_call", id: "t1", name: "Read", input: { path: "notes.md" } };
              yield { type: "tool_result", id: "t1", output: "the notes" };
              yield { type: "text", delta: `${id} found it` };
              yield { type: "done", resumeToken: `${id}-resume` };
              return;
            }
            // The instructions this session was opened with.
            if ((turn.text.trim().split("\n").at(-1) ?? "") === "PROMPT?") {
              yield { type: "text", delta: `${id} prompt: ${o.agent.prompt} | in system prompt: ${o.systemPrompt.includes(o.agent.prompt)}` };
              yield { type: "done", resumeToken: `${id}-resume` };
              return;
            }
            // A task's first turn ends with the hub's "When you are done…" line: its goal counts as the last line.
            const last = lastLine(turn.text.replace(/\n+When you are done[^\n]*\s*$/, ""));
            // Its process dies mid-turn, after a first word.
            if (last.endsWith("CRASH")) {
              yield { type: "text", delta: `${id} started` };
              yield { type: "error", message: "RPC peer closed", fatal: true };
              return;
            }
            if (last.endsWith("SLOW") || last.endsWith("BRIEF") || turn.text.includes("LINGER")) {
              yield { type: "text", delta: `${id} is thinking` };
              await new Promise<void>((resolve) => {
                slow.set(o.sessionId, resolve);
                setTimeout(resolve, last.endsWith("SLOW") ? 5000 : 800);
              });
              slow.delete(o.sessionId);
              const more = steered.get(o.sessionId) ?? [];
              steered.delete(o.sessionId);
              if (more.length) {
                // After the hub has heard that the input was taken (it starts a new message for the rest).
                await sleep(150);
                yield { type: "text", delta: `${id} also heard: ${more.map(lastLine).join(" + ")}` };
              }
              yield { type: "done", resumeToken: `${id}-resume` };
              return;
            }
            const handoff = /HANDOFF (\S+)$/.exec(turn.text.trim().split("\n").at(-1) ?? "");
            if (handoff) {
              yield { type: "text", delta: `over to @${handoff[1]}` };
              yield { type: "done", resumeToken: `${id}-resume` };
              return;
            }
            // A quiet look with nothing to say.
            if (last === "QUIET?") {
              yield { type: "text", delta: "[quiet]" };
              yield { type: "done", resumeToken: `${id}-resume` };
              return;
            }
            if (turn.text.includes("WHOLE?")) {
              yield { type: "text", delta: `${id} read: ${turn.text}` };
              yield { type: "done", resumeToken: `${id}-resume` };
              return;
            }
            if (turn.text.includes("ECHO?")) {
              const seen = turn.text.split("\n").filter((l) => l.startsWith("["));
              yield { type: "text", delta: `${id} saw: ${seen.join(" | ")}` };
              yield { type: "done", resumeToken: `${id}-resume` };
              return;
            }
            const verdicts = /VERDICTS (\S+)/.exec(turn.text);
            if (verdicts && turn.text.includes("You review the change")) {
              const list = verdicts[1].split(",");
              const note = /NOTE (\S+)/.exec(turn.text)?.[1];
              const key = note ? `${verdicts[1]} ${note}` : verdicts[1];
              const n = verdictsUsed.get(key) ?? 0;
              verdictsUsed.set(key, n + 1);
              const verdict = list[Math.min(n, list.length - 1)];
              // "NOTES [json]": the notes of the first turn as items; "STILL n1,n2": a re-check says which still stand.
              const items = /NOTES (\[.*?\])(?:\s|$)/.exec(turn.text)?.[1];
              const still = /STILL (\S+)/.exec(turn.text)?.[1];
              const args: Record<string, unknown> = items
                ? { verdict, notes: n === 0 ? JSON.parse(items) : [], ...(n > 0 && still ? { still: stillAt(still, n) } : {}) }
                : { verdict, notes: verdict === "changes" ? (note ? `Fix ${note}` : "Rename the button to Save") : "Looks good" };
              yield { type: "tool_call", id: "v1", name: "workflow_verdict", input: args };
              const r = await mcpCall(o, "workflow_verdict", args);
              yield { type: "tool_result", id: "v1", output: r.text, isError: r.isError };
              yield { type: "text", delta: `review: ${verdict}${r.isError ? ` (refused: ${r.text})` : ""}` };
              yield { type: "done", resumeToken: `${id}-resume` };
              return;
            }
            const m = /CALL (\S+) (\{.*\})/.exec(turn.text);
            if (m && !turn.text.includes("[System]")) {
              yield { type: "tool_call", id: "c1", name: m[1], input: JSON.parse(m[2]) };
              const r = await mcpCall(o, m[1], JSON.parse(m[2]));
              yield { type: "tool_result", id: "c1", output: r.text, isError: r.isError };
              yield { type: "text", delta: `tool said: ${r.text}` };
            } else {
              const last = turn.text.trim().split("\n").at(-1);
              yield { type: "text", delta: `${id} heard: ${last}` };
            }
            yield { type: "done", resumeToken: `${id}-resume` };
          },
          ...(id === "fake"
            ? {
                steer(turn: { text: string }) {
                  const wake = slow.get(o.sessionId);
                  if (!wake) return false;
                  steered.set(o.sessionId, [...(steered.get(o.sessionId) ?? []), turn.text]);
                  wake();
                  return true;
                },
              }
            : {}),
          warm() {
            warmed.add(o.sessionId);
          },
          interrupt() {
            slow.get(o.sessionId)?.();
          },
          close() {},
        }),
      });
    }
  },
};
