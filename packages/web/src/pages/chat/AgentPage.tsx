// An agent's long-lived dialog: "/" for the default agent, "/agent/:id" for everyone else on the team.

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Link } from "wouter";
import { leftAfter, onReadThrough, readThrough } from "../../lib/read-through";
import { useStore } from "../../lib/store";
import { agents, conversations, ensureAgentDialog, ensureAgents, ensureTeam, keptUnread, markRead, refreshTeam, session, team, useConversationMessages } from "../../state/app";
import { TopBar } from "../../components/Layout";
import { EmptyState, Spinner } from "../../components/ui";
import { t } from "../../i18n";
import { AgentHeader } from "./AgentHeader";
import { ChatMenu } from "./DetailsToggle";
import { useChatOnScreen } from "../../state/chat-on-screen";
import { editAgent } from "../../state/panel";
import { ChatView } from "./ChatView";
import { SetupGate } from "../../components/BrainSetupCard";
import { ArchivedBar } from "./AgentMenu";
import { LibraryButton } from "../../components/LibrarySheet";
import { NowButton } from "../../components/NowPane";
import { mobileMode } from "../../lib/mobile";

/**
 * Somebody is looking at the page: it is shown, and its window is the one in front. A window behind another app shows
 * its chat to nobody, so what comes there stays unread (and reaches the person as a notification). The phone app's
 * page and a page inside another (the site's demo) cannot tell the window's focus: shown is enough there.
 */
function pageWatched(): boolean {
  if (document.visibilityState !== "visible") return false;
  return mobileMode || window.parent !== window || document.hasFocus();
}

/** While the dialog is on screen, tell the hub the user has seen it up to the newest finished message. */
export function useReadMarker(conversationId: string | undefined, unread: number): void {
  const conv = useConversationMessages(conversationId);
  const [visible, setVisible] = useState(pageWatched);
  useEffect(() => {
    const onChange = () => setVisible(pageWatched());
    document.addEventListener("visibilitychange", onChange);
    window.addEventListener("focus", onChange);
    window.addEventListener("blur", onChange);
    return () => {
      document.removeEventListener("visibilitychange", onChange);
      window.removeEventListener("focus", onChange);
      window.removeEventListener("blur", onChange);
    };
  }, []);
  const newest = useMemo(() => {
    for (let i = conv.messages.length - 1; i >= 0; i--) if (conv.messages[i].status !== "streaming") return conv.messages[i].createdAt;
    return undefined;
  }, [conv.messages]);
  // Read down to the newest message that was whole on screen (the chat's view says how far), not to the chat's end:
  // thirty new messages and three of them read leave twenty-seven.
  const through = useSyncExternalStore(onReadThrough, () => readThrough(conversationId));
  const sent = useRef("");
  useEffect(() => {
    if (!conversationId || !visible || !newest || !through || unread === 0 || keptUnread(conversationId, newest)) return;
    const at = through < newest ? through : newest;
    const key = `${conversationId}|${at}`;
    if (sent.current === key) return;
    // Scrolling through new messages moves the mark many times a second: the hub hears where it came to rest.
    const timer = setTimeout(
      () => {
        sent.current = key;
        const left = leftAfter(conv.messages.map((m) => ({ at: m.createdAt, counted: m.role !== "user" && m.status !== "streaming" && !m.quiet })), at);
        void markRead(conversationId, at, left);
      },
      at === newest ? 0 : 400,
    );
    return () => clearTimeout(timer);
  }, [conversationId, visible, newest, through, unread]); // eslint-disable-line react-hooks/exhaustive-deps
}

export function AgentPage({ agentId }: { agentId?: string }) {
  const s = useStore(session);
  const list = useStore(agents);
  const members = useStore(team);
  const convs = useStore(conversations);
  useEffect(() => {
    ensureAgents();
    ensureTeam();
  }, []);

  const id = agentId ?? s?.defaultAgent;
  const agent = list?.find((a) => a.id === id);
  const member = members?.find((m) => m.agentId === id);
  const isDefault = !!s && id === s.defaultAgent;
  // An archived agent is off the team listing: its dialog is found among the conversations.
  const archived = !!agent?.archived;
  const archivedDialog = archived ? convs.find((c) => c.kind === "main" && c.agentId === id)?.id : undefined;
  const conversationId = member?.conversationId ?? archivedDialog ?? (isDefault ? s?.mainConversationId : undefined);

  // A newly added agent gets its dialog with the next team listing; an archived one's is asked from the hub by the
  // agent, since the conversations listing holds only the latest ones (once per agent).
  const asked = useRef<string>(undefined);
  useEffect(() => {
    if (!agent || asked.current === agent.id) return;
    if (agent.archived ? !archivedDialog : members && !member) {
      asked.current = agent.id;
      void (agent.archived ? ensureAgentDialog(agent.id) : refreshTeam());
    }
  }, [agent, members, member, archivedDialog]);

  useReadMarker(conversationId, member?.unread ?? 0);
  useChatOnScreen(conversationId, agent && !archived ? agent.id : undefined);

  if (!s || !id) return null;

  if (list && !agent) {
    const fallback = list.find((a) => a.id === s.defaultAgent);
    return (
      <div className="flex h-full flex-col">
        <TopBar />
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-6">
          <EmptyState icon="bot" title={t("agent.notFound")} hint={t("agent.notFoundHint")} />
          {fallback && (
            <Link href="/" className="text-sm text-link underline">
              {t("agent.openDefault", { name: fallback.name })}
            </Link>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <TopBar>
        <AgentHeader agentId={id} />
        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          {agent && !archived && <NowButton agentId={id} />}
          <LibraryButton agentId={id} />
          <ChatMenu onSettings={agent ? () => editAgent(agent.id) : undefined} />
        </div>
      </TopBar>
      <div className="min-h-0 flex-1">
        {conversationId ? (
          <ChatView
            key={conversationId}
            conversationId={conversationId}
            header={false}
            bottom={archived ? undefined : <SetupGate conversationId={conversationId} agentId={id} />}
            emptyHint={archived ? "" : agent && !isDefault ? t("agent.emptyHint", { name: agent.name }) : undefined}
            dock={agent && archived ? <ArchivedBar agent={agent} /> : undefined}
          />
        ) : agent && archived ? (
          <div className="flex h-full flex-col justify-end px-3 pb-3 sm:px-6">
            <div className="mx-auto w-full max-w-3xl">
              <ArchivedBar agent={agent} />
            </div>
          </div>
        ) : (
          <div className="flex justify-center py-10">
            <Spinner />
          </div>
        )}
      </div>
    </div>
  );
}
