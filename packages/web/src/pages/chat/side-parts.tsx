// What the side column's rows and its favorites' tiles share: how a chat's menu opens, files dropped on a chat, what
// a chat shows of itself (its picture, what goes on there), the mark of something waiting.

import { useRef, useState, type DragEvent } from "react";
import { useLocation } from "wouter";
import { Hourglass } from "lucide-react";
import type { AgentDef } from "@piomio/shared";
import { shortTime } from "../../lib/format";
import type { MenuAnchor } from "../../lib/menu";
import type { SideChat } from "../../lib/side-list";
import { addFiles } from "../../state/attachments";
import { AgentAvatar, AvatarPair } from "../../components/AgentAvatar";
import { menuAnchorFor, useLongPress } from "../../components/ContextMenu";
import { cx } from "../../components/ui";
import { t } from "../../i18n";
import { ChannelTile } from "../channels/ChannelTile";

/** What a row needs of a menu: the agents', the group chats' and the channels' menus all have it. */
export interface RowMenu {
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

/**
 * Files dragged onto a row: the row lights up, and dropped they are attached in its chat (uploading at once), which
 * opens so the person adds what to do with them. Nothing without a chat (an archived agent's row, a channel).
 */
export function useFileDrop(conversationId: string | undefined, href: string, onNavigate?: () => void) {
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
export interface ChatLook {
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

export function lookOf(c: SideChat, byId: Map<string, AgentDef>): ChatLook {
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
export function Face({ c, size, byId, ring, running }: { c: SideChat; size: number; byId: Map<string, AgentDef>; ring: string; running: boolean }) {
  if (c.kind === "agent") return <AgentAvatar avatar={c.agent.avatar} id={c.agent.id} name={c.agent.name} size={size} running={running} className={c.agent.archived ? "opacity-75 saturate-50" : undefined} />;
  if (c.kind === "group") {
    const members = c.group.members.map((id) => byId.get(id) ?? { id, name: id, avatar: undefined });
    return <AvatarPair agents={members} size={size} running={running} ring={ring} className={c.group.archived ? "opacity-75 saturate-50" : undefined} />;
  }
  return <ChannelTile feedId={c.feed.id} size={size} paused={!c.feed.enabled} className={c.feed.archived ? "opacity-75 saturate-50" : undefined} />;
}

/** Something here waits for the person: a small ink mark, apart from the amber of "unread" and the dot of "working". */
export function WaitingMark({ n, small }: { n: number; small?: boolean }) {
  const label = t("attention.row", { n });
  return (
    <span className={cx("candy animate-pop flex shrink-0 items-center justify-center rounded-full", small ? "size-3.5" : "size-[17px]")} role="img" title={label} aria-label={label}>
      <Hourglass className={small ? "size-2" : "size-2.5"} strokeWidth={2.6} />
    </span>
  );
}

export interface ChatProps {
  c: SideChat;
  active: boolean;
  /** How many things there wait for the person. */
  waiting?: number;
  menu: RowMenu;
  byId: Map<string, AgentDef>;
  onNavigate?: () => void;
}

