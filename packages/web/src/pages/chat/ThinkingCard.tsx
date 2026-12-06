// How an agent thinks for each kind of work, as a live card in its chat (a `thinking` part, from thinking_show or
// thinking_set): a preset per kind, or "as in the chat" for the kinds that follow the dialog's choice.

import { useEffect } from "react";
import { Brain } from "lucide-react";
import { useStore } from "../../lib/store";
import { agents, ensureAgents } from "../../state/app";
import { ensureThinking, thinking } from "../../state/thinking";
import { t } from "../../i18n";
import { ThinkingRows } from "./ThinkingRows";

export function ThinkingCard({ agentId }: { agentId: string }) {
  const views = useStore(thinking);
  const team = useStore(agents);
  useEffect(() => ensureAgents(), []);
  useEffect(() => ensureThinking(agentId), [agentId]);
  const view = views[agentId];
  const agent = team?.find((a) => a.id === agentId);
  if (!view || !team) return <div className="my-2 h-48 max-w-md animate-pulse rounded-2xl bg-surface-2" />;
  if (!agent) return <div className="my-2 max-w-md rounded-2xl border border-dashed border-border px-3 py-2.5 text-sm text-muted">{t("thinking.gone")}</div>;

  return (
    <div className="my-2 max-w-full overflow-hidden rounded-2xl border border-border bg-surface shadow-card sm:max-w-md">
      <div className="flex items-start gap-3 p-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-surface-2 text-muted">
          <Brain className="size-5" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-semibold">{t("thinking.card.title", { agent: agent.name })}</span>
          <span className="line-clamp-3 text-[13px] text-muted">{t("thinking.card.hint")}</span>
        </span>
      </div>
      <div className="border-t border-border">
        <ThinkingRows agentId={agentId} />
      </div>
    </div>
  );
}
