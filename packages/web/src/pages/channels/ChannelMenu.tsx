// A channel's menu (a right click on its row, a long press on a touch screen, "⋯" on hover) and what follows it: its
// settings chat, the confirmation before deleting, and the bar an archived channel shows under its posts.

import { useEffect, useState, type ReactNode } from "react";
import { useLocation } from "wouter";
import { Archive, ArchiveRestore, CheckCheck, SlidersHorizontal, Star, StarOff, Trash2 } from "lucide-react";
import type { Feed } from "@piomio/shared";
import { useStore } from "../../lib/store";
import { errorText } from "../../lib/api";
import { channelMenuActions, feedForPath, type ChannelMenuAction } from "../../lib/feeds";
import { chatForPath } from "../../lib/team";
import type { MenuAnchor } from "../../lib/menu";
import { archiveFeed, deleteFeed, feeds, markFeedRead, pinFeed } from "../../state/feeds";
import { askInChat } from "../../state/ask";
import { chatIsFavorite, ensureFavorites, favorites, toggleChatFavorite } from "../../state/favorites";
import { favoriteId } from "@piomio/shared/favorites";
import { withIconItem } from "../../components/IconPicker";
import { toast } from "../../state/toast";
import { ContextMenu, type MenuItem } from "../../components/ContextMenu";
import { Button, Modal } from "../../components/ui";
import { t, type MessageKey } from "../../i18n";
import { RestoreBar, run } from "../chat/AgentMenu";

const ICONS: Record<ChannelMenuAction, ReactNode> = {
  pin: <Star className="size-4" />,
  unpin: <StarOff className="size-4" />,
  read: <CheckCheck className="size-4" />,
  settings: <SlidersHorizontal className="size-4" />,
  archive: <Archive className="size-4" />,
  restore: <ArchiveRestore className="size-4" />,
  delete: <Trash2 className="size-4" />,
};

const LABELS: Record<ChannelMenuAction, MessageKey> = {
  pin: "agentMenu.pin",
  unpin: "agentMenu.unpin",
  read: "agentMenu.markRead",
  settings: "channel.settings",
  archive: "agentMenu.archive",
  restore: "agentMenu.restore",
  delete: "agentMenu.delete",
};

/** The channel's settings: the chat it was made in, or a new request in its editor's chat. */
export function openChannelSettings(feed: Feed, navigate: (to: string) => void): void {
  if (feed.chatId) navigate(`/chat/${encodeURIComponent(feed.chatId)}`);
  else askInChat(feed.agentId, t("channel.settingsRequest", { title: feed.title }), navigate).catch((e) => toast(errorText(e), "error"));
}

export interface ChannelMenuApi {
  /** Opens the channel's menu at a point or under a box. */
  open: (feedId: string, anchor: MenuAnchor) => void;
  /** "⋯": opens it, or closes it when it is open for this channel. */
  toggle: (feedId: string, anchor: MenuAnchor) => void;
  /** The channel whose menu is open. */
  openFor?: string;
  /** The menu and its dialog: render once. */
  element: ReactNode;
}

/** One channel menu with its delete dialog for the list of channels. */
export function useChannelMenu({ onIcon }: { onIcon?: (favoriteId: string, anchor: MenuAnchor) => void } = {}): ChannelMenuApi {
  const favs = useStore(favorites);
  useEffect(ensureFavorites, []);
  const list = useStore(feeds);
  const [loc, navigate] = useLocation();
  const [menu, setMenu] = useState<{ feedId: string; anchor: MenuAnchor } | null>(null);
  const [deleting, setDeleting] = useState<Feed>();

  const feed = menu ? list?.find((f) => f.id === menu.feedId) : undefined;

  const act = (action: ChannelMenuAction, f: Feed) => {
    switch (action) {
      case "pin":
      case "unpin":
        return toggleChatFavorite(favs, { kind: "channel", ref: f.id }, action === "pin", () => void run(pinFeed(f.id, action === "pin")));
      case "read":
        return void markFeedRead(f.id);
      case "settings":
        return openChannelSettings(f, navigate);
      case "archive":
        return void run(archiveFeed(f.id, true), t("channelMenu.archived", { title: f.title }));
      case "restore":
        return void run(archiveFeed(f.id, false), t("channelMenu.restored", { title: f.title }));
      case "delete":
        return setDeleting(f);
    }
  };

  const favorite = feed ? { kind: "channel" as const, ref: feed.id } : undefined;
  const own: MenuItem[] = feed
    ? channelMenuActions({ archived: feed.archived, pinned: chatIsFavorite(favs, favorite!, feed.pinned !== undefined), unread: feed.unread }).map((action) => ({
        id: action,
        label: t(LABELS[action]),
        icon: ICONS[action],
        danger: action === "delete",
        divider: action === "archive" || (action === "delete" && !!feed.archived),
        onSelect: () => act(action, feed),
      }))
    : [];
  const items = withIconItem(own, onIcon && menu && favorite ? () => onIcon(favoriteId(favorite), menu.anchor) : undefined);

  const confirmDelete = async (archiveInstead: boolean) => {
    if (!deleting) return;
    const f = deleting;
    // Its page or its settings chat, if on screen, gives way to the default agent's chat before the list forgets it.
    const leave = () => (feedForPath(loc) === f.id || (!!f.chatId && chatForPath(loc) === f.chatId)) && navigate("/");
    const ok = archiveInstead
      ? await run(archiveFeed(f.id, true), t("channelMenu.archived", { title: f.title }))
      : await run(deleteFeed(f.id, leave), t("channelMenu.deleted", { title: f.title }));
    if (ok) setDeleting(undefined);
  };

  const element = (
    <>
      {menu && feed && <ContextMenu key={feed.id} anchor={menu.anchor} items={items} label={feed.title} onClose={() => setMenu(null)} />}
      <DeleteChannelDialog feed={deleting} onConfirm={confirmDelete} onClose={() => setDeleting(undefined)} />
    </>
  );

  return {
    open: (feedId, anchor) => setMenu({ feedId, anchor }),
    toggle: (feedId, anchor) => setMenu((m) => (m?.feedId === feedId ? null : { feedId, anchor })),
    openFor: menu?.feedId,
    element,
  };
}

/** "Delete <title>?": the channel, its posts and its settings chat go for good; the archive keeps them. */
function DeleteChannelDialog({ feed, onConfirm, onClose }: { feed?: Feed; onConfirm: (archiveInstead: boolean) => Promise<void>; onClose: () => void }) {
  const [busy, setBusy] = useState<"delete" | "archive">();
  const go = async (what: "delete" | "archive") => {
    setBusy(what);
    try {
      await onConfirm(what === "archive");
    } finally {
      setBusy(undefined);
    }
  };
  const archived = !!feed?.archived;
  return (
    <Modal
      open={!!feed}
      onClose={onClose}
      title={feed ? t("channelMenu.deleteTitle", { title: feed.title }) : ""}
      footer={
        <>
          {!archived && (
            <Button variant="ghost" className="mr-auto" disabled={!!busy} loading={busy === "archive"} onClick={() => void go("archive")}>
              {t("agentMenu.archiveInstead")}
            </Button>
          )}
          <Button onClick={onClose} disabled={!!busy}>
            {t("common.cancel")}
          </Button>
          <Button variant="danger" disabled={!!busy} loading={busy === "delete"} onClick={() => void go("delete")}>
            {t("agentMenu.delete")}
          </Button>
        </>
      }
    >
      {feed && <p className="text-sm">{t(archived ? "channelMenu.deleteTextArchived" : "channelMenu.deleteText")}</p>}
    </Modal>
  );
}

/** Under an archived channel's posts: it is not gathered until it comes back. */
export function ChannelArchivedBar({ feed }: { feed: Pick<Feed, "id" | "title"> }) {
  return <RestoreBar text={t("channel.archivedBar", { title: feed.title })} onRestore={() => run(archiveFeed(feed.id, false), t("channelMenu.restored", { title: feed.title }))} />;
}
