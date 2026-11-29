// A compact line for computer_* calls in the chat; a click shows the result.

import { useState } from "react";
import type { CSSProperties } from "react";
import { Badge, Spinner } from "@piomio/ui";
import type { ToolResultProps } from "@piomio/ui";
import { cut, t } from "./host.ts";

const C: Record<string, CSSProperties> = {
  box: { margin: "4px 0", fontSize: 13 },
  head: { display: "flex", alignItems: "center", gap: 6, background: "transparent", border: 0, padding: 0, color: "inherit", font: "inherit", cursor: "pointer", textAlign: "left" },
  muted: { opacity: 0.65 },
  pre: { margin: "6px 0 0", padding: 8, borderRadius: 6, background: "rgba(127,127,127,.1)", whiteSpace: "pre-wrap", wordBreak: "break-word", maxHeight: 320, overflow: "auto", fontSize: 12 },
};

const LABELED = new Set(["apps", "setup", "app", "snapshot", "text", "look", "wait", "click", "type", "key", "menu", "scroll", "drag", "submit", "file", "screen", "teach", "journal"]);

/** What was done, in the person's language, from the call's own input. */
export function callLabel(name: string, input: Record<string, unknown>): string {
  if (!LABELED.has(name)) return `computer_${name}`;
  const s = (k: string) => (typeof input[k] === "string" ? (input[k] as string) : "");
  switch (name) {
    case "app":
      return t("ui.call.app", { app: cut(s("app"), 40) });
    case "type":
      return t("ui.call.type", { count: s("text").length });
    case "key":
      return t("ui.call.key", { keys: s("keys") });
    case "menu":
      return t("ui.call.menu", { item: cut(Array.isArray(input.path) ? input.path.join(" › ") : "", 60) });
    case "submit":
      return t("ui.call.submit", { label: cut(s("label"), 40) });
    case "screen":
      return t(input.off === true ? "ui.call.screenOff" : "ui.call.screen");
    case "teach":
      return t("ui.call.teach", { goal: cut(s("goal"), 60) });
    case "journal":
      return t(input.action === "forget" ? "ui.call.journalForget" : "ui.call.journal");
    default:
      return t(`ui.call.${name}`);
  }
}

export function ComputerCall({ call, result }: ToolResultProps) {
  const [open, setOpen] = useState(false);
  const name = call.name.replace(/^.*?computer_/, "");
  const input = (call.input ?? {}) as Record<string, unknown>;
  const detail = typeof input.description === "string" ? input.description : "";
  return (
    <div style={C.box}>
      <button type="button" style={C.head} onClick={() => setOpen(!open)}>
        <span aria-hidden>🖥️</span>
        <span style={{ fontWeight: 500 }}>{callLabel(name, input)}</span>
        {detail && <span style={C.muted}>· {cut(detail, 80)}</span>}
        {!result ? <Spinner size={12} /> : result.isError ? <Badge tone="danger">!</Badge> : null}
      </button>
      {open && result && <pre style={C.pre}>{result.output}</pre>}
    </div>
  );
}
