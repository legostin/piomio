// The side column's list, one for everything: the pinned chats as tiles of faces on top (the default agent first, the
// always-on companion beside it), then "Chats" (every agent's dialog, the group chats and the channels together,
// whoever was written to last first, one line each), then the projects as folders with their open tasks inside. What
// a line cannot say (the last message, unsent text) is its hint on hover. A tile or row shows whether someone is
// working there, how much is unread and whether something waits for the person (an ink mark); each has its menu
// (right click, a long press, "⋯" on a row). A file dropped on one is attached in that chat, which opens for the
// words to go with it. The archived wait behind "Archive · N" at the end of the chats. New things are made from the
// "New" button beside the search (components/NewMenu.tsx).

import { useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { Link, useLocation } from "wouter";
import { Archive, ArrowLeft, ChevronRight, Hourglass, PencilLine, Sparkles, Star } from "lucide-react";
import type { AgentDef } from "@piomio/shared";
import { useStore } from "../../lib/store";
import { shortTime } from "../../lib/format";
import type { MenuAnchor } from "../../lib/menu";
import { chatName, chatUnread, sideList, type SideChat } from "../../lib/side-list";
import { agents, ensureAgents, ensureGroups, ensureTeam, groups, session, team, useSelector } from "../../state/app";
import { addFiles } from "../../state/attachments";
import { draftLine, drafts } from "../../state/drafts";
import { ensureFeeds, feeds } from "../../state/feeds";
import { askInChat } from "../../state/ask";
import { desktopApp, desktopPio } from "../../lib/desktop";
import { sidebarFolded } from "../../state/prefs";
import { AgentAvatar, AvatarPair } from "../../components/AgentAvatar";
import { UnreadBadge } from "../../components/UnreadBadge";
import { waitingByRow } from "../../lib/attention";
import { useAttention } from "../../state/attention";
import { menuAnchorFor, useLongPress } from "../../components/ContextMenu";
import { cx, IconButton, Spinner } from "../../components/ui";
import { t } from "../../i18n";
import { MoreButton, useAgentMenu } from "./AgentMenu";
import { useGroupMenu } from "./GroupMenu";
import { ChannelTile } from "../channels/ChannelTile";
import { useChannelMenu } from "../channels/ChannelMenu";
import { ProjectFolders } from "../projects/ProjectFolders";
import { SectionHead } from "./SectionHead";

/** What a row needs of a menu: the agents', the group chats' and the channels' menus all have it. */
interface RowMenu {
  open: (id: string, anchor: MenuAnchor) => void;
  toggle: (id: string, anchor: MenuAnchor) => void;
  openFor?: string;
}

/** Right click, a long press and the menu key open the row's menu; iOS shows no link preview of its own. */
export function useMenuTriggers(id: string, menu: Pick<RowMenu, "open">) {
  const press = useLongPress((anchor) => menu.open(id, anchor));
  return {
    ...press,
    onContextMenu: (e: React.MouseEvent<HTMLElement>) => {
      e.preventDefault();
      menu.open(id, menuAnchorFor(e));
    },
  };
}

/** The unsent text of a chat that is not the open one, as one line; "" without any. */
function useDraft(conversationId: string | undefined, active: boolean): string {
  return useSelector(drafts, (all) => (active || !conversationId ? "" : draftLine(all[conversationId])));
}

/**
 * Files dragged onto a row: the row lights up, and dropped they are attached in its chat (uploading at once), which
 * opens so the person adds what to do with them. Nothing without a chat (an archived agent's row, a channel).
 */
function useFileDrop(conversationId: string | undefined, href: string, onNavigate?: () => void) {
  const [over, setOver] = useState(false);
  const depth = useRef(0);
  const [, navigate] = useLocation();
  const carries = (e: DragEvent) => !!conversationId && [...e.dataTransfer.types].includes("Files");
  return {
    over,
    handlers: {
      onDragEnter: (e: DragEvent) => {
        if (!carries(e)) return;
        e.preventDefault();
        depth.current++;
        setOver(true);
      },
      onDragOver: (e: DragEvent) => {
        if (!carries(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
      },
      onDragLeave: () => {
        depth.current = Math.max(0, depth.current - 1);
        if (!depth.current) setOver(false);
      },
      onDrop: (e: DragEvent) => {
        if (!carries(e) || !conversationId) return;
        e.preventDefault();
        depth.current = 0;
        setOver(false);
        addFiles(conversationId, [...e.dataTransfer.files]);
        navigate(href);
        onNavigate?.();
      },
    },
  };
}

/** Keeps a row's text from being selected by a long press, and iOS from previewing its link. */
export const NO_CALLOUT = "select-none [-webkit-touch-callout:none]";

/** What a tile or row shows of its chat, whatever its kind. */
interface ChatLook {
  /** The id its menu goes by. */
  menuId: string;
  menuLabel: string;
  /** The chat a draft waits in. */
  conversationId?: string;
  /** The chat dropped files go to. */
  dropTo?: string;
  archived: boolean;
  /** What is going on right now, in words; undefined while nothing is. */
  running?: string;
  time?: string;
  /** The last line: what the row says on hover. */
  preview: string;
}

function lookOf(c: SideChat, byId: Map<string, AgentDef>): ChatLook {
  if (c.kind === "agent") {
    const last = c.member?.lastMessage;
    const presence = c.agent.companion ? c.member?.presence : undefined;
    return {
      menuId: c.agent.id,
      menuLabel: t("agentMenu.open", { name: c.agent.name }),
      conversationId: c.member?.conversationId,
      dropTo: c.agent.archived ? undefined : c.member?.conversationId,
      archived: !!c.agent.archived,
      running: presence ? t(`team.presence.${presence}`) : c.member?.running ? t("team.working") : undefined,
      time: last ? shortTime(last.createdAt) : undefined,
      preview: last ? (last.role === "user" ? t("team.you", { text: last.text }) : last.text) : c.agent.description || (c.agent.companion ? t("team.companionIdle") : t("team.noMessages")),
    };
  }
  if (c.kind === "group") {
    const g = c.group;
    const name = (id: string | undefined) => (id ? (byId.get(id)?.name ?? id) : "");
    const last = g.lastMessage;
    const speaker = g.running ? g.speaking[0] : undefined;
    return {
      menuId: g.conversationId,
      menuLabel: t("groupMenu.open", { title: g.title }),
      conversationId: g.conversationId,
      dropTo: g.archived ? undefined : g.conversationId,
      archived: !!g.archived,
      running: g.running ? (speaker ? t("group.speaking", { name: name(speaker) }) : t("team.working")) : undefined,
      time: last ? shortTime(last.createdAt) : undefined,
      preview: last
        ? last.role === "user"
          ? t("team.you", { text: last.text })
          : last.agentId
            ? t("team.said", { name: name(last.agentId), text: last.text })
            : last.text
        : g.members.map((id) => name(id)).join(", "),
    };
  }
  const f = c.feed;
  const gathering = !!f.runningTaskId;
  return {
    menuId: f.id,
    menuLabel: t("channelMenu.open", { title: f.title }),
    archived: !!f.archived,
    running: gathering ? (f.lastPost ? t("team.working") : t("channel.gatheringFirst")) : undefined,
    time: f.lastPost ? shortTime(f.lastPost.createdAt) : undefined,
    preview: f.lastPost?.title ?? f.brief,
  };
}

/** The chat's picture: an agent's face, a group's two faces, a channel's tile. `ring`: the background behind it. */
function Face({ c, size, byId, ring, running }: { c: SideChat; size: number; byId: Map<string, AgentDef>; ring: string; running: boolean }) {
  if (c.kind === "agent") return <AgentAvatar avatar={c.agent.avatar} id={c.agent.id} name={c.agent.name} size={size} running={running} className={c.agent.archived ? "opacity-75 saturate-50" : undefined} />;
  if (c.kind === "group") {
    const members = c.group.members.map((id) => byId.get(id) ?? { id, name: id, avatar: undefined });
    return <AvatarPair agents={members} size={size} running={running} ring={ring} className={c.group.archived ? "opacity-75 saturate-50" : undefined} />;
  }
  return <ChannelTile feedId={c.feed.id} size={size} paused={!c.feed.enabled} className={c.feed.archived ? "opacity-75 saturate-50" : undefined} />;
}

/** Something here waits for the person: a small ink mark, apart from the amber of "unread" and the dot of "working". */
function WaitingMark({ n }: { n: number }) {
  const label = t("attention.row", { n });
  return (
    <span className="candy animate-pop flex size-[17px] shrink-0 items-center justify-center rounded-full" role="img" title={label} aria-label={label}>
      <Hourglass className="size-2.5" strokeWidth={2.6} />
    </span>
  );
}

interface ChatProps {
  c: SideChat;
  active: boolean;
  /** How many things there wait for the person. */
  waiting?: number;
  menu: RowMenu;
  byId: Map<string, AgentDef>;
  onNavigate?: () => void;
}

/** A pinned chat: its face alone, the name and what goes on there on hover; marks at the corner. */
function Tile({ c, active, waiting = 0, menu, byId, onNavigate }: ChatProps) {
  const look = lookOf(c, byId);
  const triggers = useMenuTriggers(look.menuId, menu);
  const drop = useFileDrop(look.dropTo, c.path, onNavigate);
  const menuOpen = menu.openFor === look.menuId;
  const unread = chatUnread(c);
  const name = chatName(c);
  const companion = c.kind === "agent" && !!c.agent.companion;
  const open = () => {
    // The companion's face comes back onto the screen with its chat (the face's ✕ puts it away).
    const app = companion ? desktopApp() : undefined;
    if (app && !app.pio) desktopPio(app, true);
    onNavigate?.();
  };
  const says = drop.over ? t("team.dropFile") : (look.running ?? look.preview);
  return (
    <div className="relative" {...drop.handlers}>
      <Link
        href={c.path}
        onClick={open}
        aria-current={active ? "page" : undefined}
        aria-label={look.running ? `${name} · ${look.running}` : name}
        title={says ? `${name} · ${says}` : name}
        className={cx(
          "press flex h-11 items-center justify-center rounded-xl",
          NO_CALLOUT,
          active ? "bg-row-active ring-1 ring-fg/15 ring-inset" : menuOpen || drop.over ? "bg-row-active" : "bg-row-hover hover:bg-row-active",
          drop.over && "ring-1 ring-fg/25 ring-inset",
        )}
        {...triggers}
      >
        <span className="relative flex">
          <Face c={c} size={26} byId={byId} ring={active ? "bg-row-active ring-row-active" : "bg-row-hover ring-row-hover"} running={!!look.running} />
          {c.kind === "agent" && c.lead && <Star className="absolute -right-1.5 -bottom-1 size-2.5 fill-muted/70 text-transparent" role="img" aria-label={t("team.defaultAgent")} />}
          {companion && c.member?.presence && <span className="live-dot absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-row-hover" aria-hidden />}
        </span>
      </Link>
      {(waiting > 0 || unread > 0) && (
        <span className="pointer-events-none absolute -top-1 -right-1 flex items-center gap-0.5">
          {waiting > 0 && <WaitingMark n={waiting} />}
          {unread > 0 && <UnreadBadge n={unread} />}
        </span>
      )}
    </div>
  );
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
        {c.kind === "agent" && c.lead && <Star className="size-3 shrink-0 fill-muted/60 text-transparent" role="img" aria-label={t("team.defaultAgent")} />}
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
  const agentMenu = useAgentMenu({ onNavigate });
  const groupMenu = useGroupMenu();
  const channelMenu = useChannelMenu();
  useEffect(() => {
    ensureAgents();
    ensureTeam();
    ensureGroups();
    ensureFeeds();
  }, []);
  const byId = useMemo(() => new Map((agentList ?? []).map((a) => [a.id, a])), [agentList]);
  const waitingItems = useAttention();
  // What waits for the person, by the chat it belongs to.
  const waits = useMemo(() => waitingByRow(waitingItems ?? [], new Set((groupList ?? []).map((g) => g.conversationId))), [waitingItems, groupList]);
  const { tiles, rows, archived } = useMemo(
    () => sideList({ agents: agentList, members, groups: groupList, feeds: feedList, defaultAgent: s?.defaultAgent }),
    [agentList, members, groupList, feedList, s?.defaultAgent],
  );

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
  const hasCompanion = tiles.some((c) => c.kind === "agent" && c.agent.companion);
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
            {tiles.length > 0 && (
              <div className="grid grid-cols-4 gap-1.5 px-0.5 pt-0.5 pb-1.5">
                {tiles.map((c) => (
                  <Tile key={c.key} {...props(c)} />
                ))}
              </div>
            )}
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
      {agentMenu.element}
      {groupMenu.element}
      {channelMenu.element}
    </div>
  );
}
