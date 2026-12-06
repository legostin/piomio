// The header of a dialog: who you are talking to, small. Its face (alive while it works) and name open its settings;
// "working…" shows under the name only while it is so. Beside the name, quietly, how it thinks (a preset such as
// "Fast"), which opens the choice of preset, exact model and effort, and brain; it turns into a warning when no brain
// of the agent answers. While the person types, the face looks at the words appearing; when its reply lands, it blinks.

import { useEffect, useRef, useState } from "react";
import { useStore } from "../../lib/store";
import { agents, ensureAgents, team } from "../../state/app";
import { brains, ensureBrains } from "../../state/brains";
import { editAgent } from "../../state/panel";
import { lookToward, typing } from "../../state/typing";
import { AgentAvatar } from "../../components/AgentAvatar";
import { cx } from "../../components/ui";
import { BrainPicker } from "./BrainPicker";
import { t } from "../../i18n";

export function AgentHeader({ agentId, settings = true }: { agentId?: string; settings?: boolean }) {
  const list = useStore(agents);
  const members = useStore(team);
  const brainList = useStore(brains);
  useEffect(() => {
    ensureAgents();
    ensureBrains();
  }, []);
  const agent = list?.find((a) => a.id === agentId);
  const running = !!members?.find((m) => m.agentId === agentId)?.running;
  const name = agent?.name ?? agentId ?? t("message.assistant");
  const canEdit = !!agent && settings;
  // The person is typing to this agent: its eyes turn to the caret.
  const face = useRef<HTMLSpanElement>(null);
  const conversationId = members?.find((m) => m.agentId === agentId)?.conversationId;
  const at = useStore(typing);
  const box = at && at.conversationId === conversationId ? face.current?.getBoundingClientRect() : undefined;
  const look = at && box ? lookToward(box.left + box.width / 2, box.top + box.height / 2, at.x, at.y) : undefined;
  // Its turn is over: the reply is there.
  const [blink, setBlink] = useState(false);
  const was = useRef(running);
  useEffect(() => {
    const done = was.current && !running;
    was.current = running;
    if (!done) return;
    setBlink(true);
    const timer = setTimeout(() => setBlink(false), 900);
    return () => clearTimeout(timer);
  }, [running]);
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <button
        type="button"
        disabled={!canEdit}
        onClick={() => agent && editAgent(agent.id)}
        title={canEdit ? `${t("agent.settings")}${agent?.description ? ` · ${agent.description}` : ""}` : agent?.description}
        className="press flex min-w-0 items-center gap-2 rounded-lg py-1 pr-2.5 pl-1 text-left enabled:hover:bg-surface-2"
      >
        <span ref={face} className="flex shrink-0">
          <AgentAvatar avatar={agent?.avatar} id={agentId} name={name} size={24} running={running} look={look} blink={blink} />
        </span>
        <span className="min-w-0">
          <span className="block truncate text-[13.5px] leading-tight font-semibold">{name}</span>
          <span className={cx("block overflow-hidden text-[11px] leading-tight transition-all duration-300", running ? "max-h-4 opacity-100" : "max-h-0 opacity-0")}>
            <span className="text-working">{t("team.working")}</span>
          </span>
        </span>
      </button>
      {agent && settings && brainList && <BrainPicker agent={agent} />}
    </div>
  );
}
