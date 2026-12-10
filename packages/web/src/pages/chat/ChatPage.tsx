// /chat/:id: a group chat, or an older ad-hoc chat.

import { useEffect, useRef } from "react";
import { useLocation } from "wouter";
import { useStore } from "../../lib/store";
import { conversations, groups, session, useSelector } from "../../state/app";
import { SetupGate } from "../../components/BrainSetupCard";
import { useChatOnScreen } from "../../state/chat-on-screen";
import { useReadMarker } from "./AgentPage";
import { ChatView } from "./ChatView";
import { GroupArchivedBar } from "./GroupMenu";

export function ChatPage({ conversationId }: { conversationId?: string }) {
  const s = useStore(session);
  const id = conversationId ?? s?.mainConversationId;
  const conv = useStore(conversations).find((c) => c.id === id);
  // A group chat counts unread messages like an agent's dialog: seen once on screen.
  const unread = useSelector(groups, (list) => list?.find((g) => g.conversationId === id)?.unread ?? 0);
  // In the archive nobody writes there: the bar brings it back instead of the composer.
  const archived = useSelector(groups, (list) => list?.find((g) => g.conversationId === id && g.archived));
  useReadMarker(conv?.kind === "group" ? id : undefined, unread);
  useChatOnScreen(id);
  // A chat deleted while open (a group by an agent, a channel's settings chat with its channel) leaves for the start.
  const [, navigate] = useLocation();
  const seen = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (conv) seen.current = conv.id;
    else if (seen.current && seen.current === id) {
      seen.current = undefined;
      navigate("/");
    }
  }, [conv, id, navigate]);
  if (!s || !id) return null;
  return (
    <ChatView
      key={id}
      conversationId={id}
      bottom={archived ? undefined : <SetupGate conversationId={id} agentId={conv?.agentId} />}
      dock={archived ? <GroupArchivedBar group={archived} /> : undefined}
    />
  );
}
