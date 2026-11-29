// A question card about a conversation (a trigger that asks): its two buttons while it waits, else a line on how it
// went (researching, with its task; not needed; answered there; the chat closed).
import type { AskStatus } from "@piomio/shared";
import type { MessageKey } from "../i18n";

export interface AskView {
  buttons: boolean;
  label?: MessageKey;
  taskId?: string;
}

const LABELS: Record<Exclude<AskStatus, "pending">, MessageKey> = {
  researching: "asks.researching",
  dismissed: "asks.dismissed",
  answered: "asks.answered",
  closed: "asks.closed",
};

export function askView(ask: { id: string; status: AskStatus; taskId?: string }): AskView {
  if (ask.status === "pending") return { buttons: true };
  return { buttons: false, label: LABELS[ask.status], ...(ask.taskId ? { taskId: ask.taskId } : {}) };
}
