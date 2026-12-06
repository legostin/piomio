// How an agent thinks, one row per kind of work (chat, tasks, channels, schedule): what it comes to on the brains
// here, a preset, or "as in the chat" for the kinds that follow the dialog's choice. Saved on a tap. The rows of the
// chat's ThinkingCard and of the agent page's Thinking tab; the frame around them is the caller's.

import { useEffect, useState } from "react";
import { CalendarClock, ListChecks, MessageCircle, Newspaper } from "lucide-react";
import type { ThinkingPatch, ThinkingPreset, WorkKind } from "@piomio/shared";
import { errorText } from "../../lib/api";
import { useStore } from "../../lib/store";
import { describeThinking, ensureThinking, setThinking, thinking } from "../../state/thinking";
import { toast } from "../../state/toast";
import { cx, Spinner } from "../../components/ui";
import { t } from "../../i18n";
import { PRESETS } from "./ThinkingMenu";

const KIND_ICONS = { chat: MessageCircle, task: ListChecks, feed: Newspaper, schedule: CalendarClock } as const;

export function ThinkingRows({ agentId }: { agentId: string }) {
  const views = useStore(thinking);
  const [busy, setBusy] = useState<string>();
  useEffect(() => ensureThinking(agentId), [agentId]);
  const view = views[agentId];
  if (!view || !Array.isArray(view.kinds)) return <div className="h-40 animate-pulse bg-surface-2" />;

  const change = async (kind: WorkKind, key: string, patch: ThinkingPatch) => {
    setBusy(`${kind}:${key}`);
    try {
      await setThinking(agentId, kind, patch);
    } catch (e) {
      toast(errorText(e), "error");
    } finally {
      setBusy(undefined);
    }
  };
  const brainLabel = (ref?: string) => view.brains.find((b) => b.ref === ref)?.label;
  const chip = (selected: boolean) =>
    cx(
      "inline-flex h-7 items-center gap-1 rounded-md border px-2.5 text-xs font-medium transition disabled:opacity-60",
      selected ? "border-accent bg-accent text-accent-fg" : "border-border text-muted hover:border-fg/30 hover:text-fg",
    );

  return (
    <div className="divide-y divide-border">
    {view.kinds.map((k) => {
      const Icon = KIND_ICONS[k.kind];
      const follows = k.kind !== "chat" && !k.own;
      const exact = !!(k.own?.model || k.own?.effort);
      const how = [brainLabel(k.brain), describeThinking(view, k.brain, k.model, k.effort)].filter(Boolean).join(" · ") || t("thinking.noBrain");
      const pick = (p: ThinkingPreset) => k.own?.preset === p && !exact;
      return (
        <div key={k.kind} className="px-3 py-2.5">
          <div className="flex items-center gap-2">
            <Icon className="size-4 shrink-0 text-muted" />
            <span className="text-sm font-medium">{t(`thinking.kind.${k.kind}`)}</span>
          </div>
          <div className="mt-0.5 truncate pl-6 text-xs text-muted" title={how}>
            {how}
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {k.kind !== "chat" && (
              <button type="button" disabled={!!busy} className={chip(follows)} onClick={() => void change(k.kind, "follow", { follow: true })}>
                {busy === `${k.kind}:follow` && <Spinner size={12} />}
                {t("thinking.follow")}
              </button>
            )}
            {PRESETS.map((p) => (
              <button key={p} type="button" disabled={!!busy} className={chip(k.kind === "chat" ? k.choice.preset === p && !exact : pick(p))} onClick={() => void change(k.kind, p, { preset: p })}>
                {busy === `${k.kind}:${p}` && <Spinner size={12} />}
                {t(`thinking.preset.${p}`)}
              </button>
            ))}
            {exact && <span className={chip(true)}>{t("thinking.exactChoice")}</span>}
          </div>
        </div>
      );
    })}
    </div>
  );
}
