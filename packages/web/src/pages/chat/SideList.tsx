// The side column's list, one for everything: the favorites as tiles on top (FavoriteTiles.tsx: chats, pages,
// projects, panels and plugin pages the person keeps close), then "Chats" (every agent's dialog, the group chats and the channels together,
// whoever was written to last first, one line each), then the projects as folders with their open tasks inside. What
// a line cannot say (the last message, unsent text) is its hint on hover. A tile or row shows whether someone is
// working there, how much is unread and whether something waits for the person (an ink mark); each has its menu
// (right click, a long press, "⋯" on a row). A file dropped on one is attached in that chat, which opens for the
// words to go with it. The archived wait behind "Archive · N" at the end of the chats. New things are made from the
// "New" button beside the search (components/NewMenu.tsx).

import { useEffect, useMemo, useState } from "react";
import { Link, useLocation } from "wouter";
import { Archive, ArrowLeft, ChevronRight, Crown, PencilLine, Sparkles } from "lucide-react";
import type { AgentDef } from "@piomio/shared";
import { useStore } from "../../lib/store";
import { shortTime } from "../../lib/format";
import { favoriteTiles } from "../../lib/favorites";
import { chatName, chatUnread, sideList, type SideChat } from "../../lib/side-list";
import { agents, ensureAgents, ensureGroups, ensureTeam, groups, session, team, useSelector } from "../../state/app";
import { draftLine, drafts } from "../../state/drafts";
import { ensureFavorites, favorites } from "../../state/favorites";
import { ensureFeeds, feeds } from "../../state/feeds";
import { ensurePages, pages } from "../../state/pages";
import { ensureProjects, projects } from "../../state/projects";
import { registry } from "../../plugins/registry";
import { askInChat } from "../../state/ask";
import { sidebarFolded } from "../../state/prefs";
import { UnreadBadge } from "../../components/UnreadBadge";
import { waitingByRow } from "../../lib/attention";
import { useAttention } from "../../state/attention";
import { cx, IconButton, Spinner } from "../../components/ui";
import { t } from "../../i18n";
import { MoreButton, useAgentMenu } from "./AgentMenu";
import { useGroupMenu } from "./GroupMenu";
import { useChannelMenu } from "../channels/ChannelMenu";
import { ProjectFolders } from "../projects/ProjectFolders";
import { FavoriteTiles, useIconPicker } from "./FavoriteTiles";
import { SectionHead } from "./SectionHead";
import { Face, lookOf, NO_CALLOUT, useFileDrop, useMenuTriggers, WaitingMark, type ChatProps, type RowMenu } from "./side-parts";

export { NO_CALLOUT, useMenuTriggers } from "./side-parts";

/** The unsent text of a chat that is not the open one, as one line; "" without any. */
function useDraft(conversationId: string | undefined, active: boolean): string {
  return useSelector(drafts, (all) => (active || !conversationId ? "" : draftLine(all[conversationId])));
}

/** A chat as one line: its face, its name, then what waits, what is unread, a dot while someone works, else the time. */
function ChatRow({ c, active, waiting = 0, menu, byId, onNavigate }: ChatProps) {
  const look = lookOf(c, byId);
  const triggers = useMenuTriggers(look.menuId, menu);
  const draft = useDraft(look.conversationId, active);
  const drop = useFileDrop(look.dropTo, c.path, onNavigate);
  const menuOpen = menu.openFor === look.menuId;
  const unread = chatUnread(c);
  const says = drop.over ? t("team.dropFile") : (look.running ?? (draft ? `${t("team.draft")} ${draft}` : look.preview));
  return (
    <div className="group/agent relative" {...drop.handlers}>
      <Link
        href={c.path}
        onClick={onNavigate}
        aria-current={active ? "page" : undefined}
        title={says}
        className={cx(
          "press flex h-8 items-center gap-2 rounded-lg pl-2 group-hover/agent:pr-9 group-has-[:focus-visible]/agent:pr-9",
          menuOpen ? "pr-9" : "pr-2",
          NO_CALLOUT,
          active ? "bg-row-active" : menuOpen || drop.over ? "bg-row-hover" : "hover:bg-row-hover",
          drop.over && "ring-1 ring-fg/25 ring-inset",
        )}
        {...triggers}
      >
        <span className="flex w-[22px] shrink-0 justify-center">
          <Face c={c} size={22} byId={byId} ring={active ? "bg-row-active ring-row-active" : "bg-canvas ring-canvas"} running={!!look.running} />
        </span>
        <span className={cx("min-w-0 truncate text-[13.5px]", unread ? "font-semibold" : "font-medium", look.archived && "text-muted")}>{chatName(c)}</span>
        {c.kind === "agent" && c.lead && <Crown className="size-3 shrink-0 fill-muted/60 text-transparent" role="img" aria-label={t("team.defaultAgent")} />}
        {draft && !drop.over && <PencilLine className="size-3 shrink-0 text-muted" role="img" aria-label={t("team.draft")} />}
        <span className="min-w-0 flex-1" />
        {waiting > 0 && <WaitingMark n={waiting} />}
        {unread > 0 ? (
          <UnreadBadge n={unread} />
        ) : look.running ? (
          <span className="live-dot size-1.5 shrink-0 rounded-full" role="img" aria-label={look.running} />
        ) : (
          look.time && <span className="shrink-0 text-[11px] text-muted tabular-nums">{look.time}</span>
        )}
      </Link>
      <MoreButton label={look.menuLabel} open={menuOpen} onOpen={(anchor) => menu.toggle(look.menuId, anchor)} className="inset-y-0 right-1.5 my-auto" />
    </div>
  );
}

/**
 * A built-in plugin waiting to be turned on (Pio), at the top of the chats: anyone sees it, not only who opens the
 * Plugins panel. Chat first: it asks the default agent in the person's words, and the agent turns it on.
 */
function WaitingPluginRow({ name, onAsk }: { name: string; onAsk: () => void }) {
  return (
    <button type="button" onClick={onAsk} className="press flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-[13px] text-muted hover:bg-row-hover hover:text-fg">
      <span className="flex w-[22px] shrink-0 justify-center">
        <span className="flex size-[22px] items-center justify-center rounded-md bg-accent-soft text-accent-text">
          <Sparkles className="size-3.5" />
        </span>
      </span>
      <span className="min-w-0 flex-1 truncate">{t("team.turnOn", { name })}</span>
    </button>
  );
}

/** "Archive · N" at the end of the chats: quiet, only when something is there. */
function ArchiveRow({ n, onOpen }: { n: number; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} className="press flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-[13px] text-muted hover:bg-row-hover hover:text-fg">
      <span className="flex w-[22px] shrink-0 justify-center">
        <Archive className="size-4" />
      </span>
      <span className="min-w-0 flex-1 truncate">{t("team.archiveCount", { n })}</span>
      <ChevronRight className="size-4 shrink-0 opacity-60" />
    </button>
  );
}

export function SideList({
  activeAgentId,
  activeConversationId,
  activeFeedId,
  onNavigate,
}: {
  activeAgentId?: string;
  activeConversationId?: string;
  activeFeedId?: string;
  onNavigate?: () => void;
}) {
  const agentList = useStore(agents);
  const members = useStore(team);
  const groupList = useStore(groups);
  const feedList = useStore(feeds);
  const s = useStore(session);
  const folded = useSelector(sidebarFolded, (list) => list.includes("chats"));
  // The archived chats, opened from "Archive · N" in place of the list.
  const [archiveOpen, setArchiveOpen] = useState(false);
  const favs = useStore(favorites);
  const pageList = useStore(pages);
  const projectList = useStore(projects);
  const routes = useSelector(registry, (r) => r.routes);
  const liveViews = useSelector(registry, (r) => r.liveViews);
  useEffect(() => {
    ensureAgents();
    ensureTeam();
    ensureGroups();
    ensureFeeds();
    ensureFavorites();
  }, []);
  const byId = useMemo(() => new Map((agentList ?? []).map((a) => [a.id, a])), [agentList]);
  const waitingItems = useAttention();
  // What waits for the person, by the chat it belongs to.
  const waits = useMemo(() => waitingByRow(waitingItems ?? [], new Set((groupList ?? []).map((g) => g.conversationId))), [waitingItems, groupList]);
  const list = useMemo(
    () => sideList({ agents: agentList, members, groups: groupList, feeds: feedList, defaultAgent: s?.defaultAgent, favorites: favs }),
    [agentList, members, groupList, feedList, s?.defaultAgent, favs],
  );
  const { rows, archived } = list;
  const tiles = useMemo(
    () => favoriteTiles(list.favorites, { chats: list.chats, pages: pageList, projects: projectList, routes, liveViews }),
    [list, pageList, projectList, routes, liveViews],
  );
  // The pages and the projects are read when a favorite names one.
  const kept = list.favorites.map((f) => f.kind).join();
  useEffect(() => {
    if (kept.includes("page")) ensurePages();
    if (kept.includes("project")) ensureProjects();
  }, [kept]);
  // A favorite's own picture is chosen once the hub keeps the list (a hub from before favorites only pins chats).
  const picker = useIconPicker(list.favorites);
  const onIcon = favs ? picker.open : undefined;
  const agentMenu = useAgentMenu({ onNavigate, onIcon });
  const groupMenu = useGroupMenu({ onIcon });
  const channelMenu = useChannelMenu({ onIcon });

  const isActive = (c: SideChat) => (c.kind === "agent" ? c.agent.id === activeAgentId : c.kind === "group" ? c.group.conversationId === activeConversationId : c.feed.id === activeFeedId);
  const waitingOf = (c: SideChat) => (c.kind === "agent" ? waits.agents.get(c.agent.id) : c.kind === "group" ? waits.groups.get(c.group.conversationId) : undefined);
  const menuOf = (c: SideChat): RowMenu => (c.kind === "agent" ? agentMenu : c.kind === "group" ? groupMenu : channelMenu);
  const props = (c: SideChat): ChatProps => ({ c, active: isActive(c), waiting: waitingOf(c), menu: menuOf(c), byId, onNavigate });

  // An archived chat opened (a link, the address bar) shows the archive; the last one restored closes it.
  const openArchived = archived.some(isActive);
  useEffect(() => {
    if (openArchived) setArchiveOpen(true);
  }, [openArchived]);
  useEffect(() => {
    if (archiveOpen && agentList && !archived.length) setArchiveOpen(false);
  }, [archiveOpen, agentList, archived.length]);

  const [, navigate] = useLocation();
  // "Turn on Pio": the request goes to the default agent in the person's words, and it turns the plugin on.
  const ask = async (name: string) => {
    onNavigate?.();
    await askInChat(undefined, t("team.turnOnAsk", { name }), navigate);
  };
  const hasCompanion = [...list.tiles, ...rows].some((c) => c.kind === "agent" && c.agent.companion);
  const unreadFolded = rows.reduce((n, c) => n + chatUnread(c), 0);
  const kinds = new Set(archived.map((c) => c.kind));

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* A short window cuts the list: its last rows fade out instead of ending on a sliced line. */}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3 [mask-image:linear-gradient(to_bottom,#000_calc(100%_-_22px),transparent)]">
        {archiveOpen ? (
          <>
            <div className="flex items-center gap-1 pb-1">
              <IconButton label={t("common.back")} onClick={() => setArchiveOpen(false)} className="size-8">
                <ArrowLeft className="size-4" />
              </IconButton>
              <span className="text-[13px] font-semibold">{t("team.archive")}</span>
            </div>
            {archived.map((c) => (
              <ChatRow key={c.key} {...props(c)} />
            ))}
            {kinds.has("agent") && <p className="px-3 pt-2 text-xs leading-relaxed text-muted">{t("team.archiveHint")}</p>}
            {kinds.has("group") && <p className="px-3 pt-2 text-xs leading-relaxed text-muted">{t("team.groupsArchiveHint")}</p>}
            {kinds.has("feed") && <p className="px-3 pt-2 text-xs leading-relaxed text-muted">{t("team.channelsArchiveHint")}</p>}
          </>
        ) : (
          <>
            {!agentList && (
              <div className="flex justify-center py-6">
                <Spinner />
              </div>
            )}
            <FavoriteTiles tiles={tiles} favorites={list.favorites} chatProps={props} onIcon={picker.open} onNavigate={onNavigate} />
            {agentList && <SectionHead id="chats" label={t("side.chats")} mark={unreadFolded > 0 ? <UnreadBadge n={unreadFolded} /> : undefined} />}
            {!folded && (
              <>
                {!hasCompanion && (s?.waitingPlugins ?? []).map((p) => <WaitingPluginRow key={p.id} name={p.name} onAsk={() => void ask(p.name)} />)}
                {rows.map((c) => (
                  <ChatRow key={c.key} {...props(c)} />
                ))}
                {archived.length > 0 && <ArchiveRow n={archived.length} onOpen={() => setArchiveOpen(true)} />}
              </>
            )}
            <ProjectFolders onNavigate={onNavigate} />
          </>
        )}
      </div>
      {picker.element}
      {agentMenu.element}
      {groupMenu.element}
      {channelMenu.element}
    </div>
  );
}
