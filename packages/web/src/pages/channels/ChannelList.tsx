// The Channels tab of the sidebar: each channel with its newest post (or "gathering" while its editor works) and
// what is unread, the pinned ones first with a pin on their row; "New channel" asks for one in the chat with the
// default agent. Every channel has a menu (right click, a long press, "⋯"), and the archived ones wait behind
// "Archive · N" at the end.

import { useEffect, useState } from "react";
import { Link, useLocation } from "wouter";
import { Pin, Plus } from "lucide-react";
import type { Feed } from "@piomio/shared";
import { useStore } from "../../lib/store";
import { shortTime } from "../../lib/format";
import { feedOrder, feedPath } from "../../lib/feeds";
import { ensureFeeds, feeds } from "../../state/feeds";
import { startSetup } from "../../state/ask";
import { toast } from "../../state/toast";
import { errorText } from "../../lib/api";
import { cx, Spinner } from "../../components/ui";
import { UnreadBadge } from "../../components/UnreadBadge";
import { AddRow, ArchiveHeader, ArchiveRow, NO_CALLOUT, useMenuTriggers } from "../chat/TeamList";
import { MoreButton } from "../chat/AgentMenu";
import { ChannelTile } from "./ChannelTile";
import { useChannelMenu, type ChannelMenuApi } from "./ChannelMenu";
import { t } from "../../i18n";

function ChannelRow({ feed, active, menu, onNavigate }: { feed: Feed; active: boolean; menu: ChannelMenuApi; onNavigate?: () => void }) {
  const running = !!feed.runningTaskId;
  const preview = feed.lastPost?.title ?? (running ? t("channel.gatheringFirst") : feed.brief);
  const triggers = useMenuTriggers(feed.id, menu);
  const menuOpen = menu.openFor === feed.id;
  return (
    <div className="group/agent relative">
      <Link
        href={feedPath(feed.id)}
        onClick={onNavigate}
        aria-current={active ? "page" : undefined}
        className={cx("press flex items-center gap-2.5 rounded-lg px-2 py-1.5", NO_CALLOUT, active ? "bg-row-active" : menuOpen ? "bg-row-hover" : "hover:bg-row-hover")}
        {...triggers}
      >
        <ChannelTile feedId={feed.id} size={30} running={running} paused={!feed.enabled} className={feed.archived ? "opacity-75 saturate-50" : undefined} />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span className={cx("min-w-0 flex-1 truncate text-[13.5px]", feed.unread ? "font-semibold" : "font-medium")}>{feed.title}</span>
            {feed.lastPost && (
              <span
                className={cx(
                  "shrink-0 font-mono text-[10.5px] tabular-nums transition-opacity",
                  feed.unread ? "text-fg" : "text-muted",
                  menuOpen ? "opacity-0" : "group-hover/agent:opacity-0 group-has-[:focus-visible]/agent:opacity-0",
                )}
              >
                {shortTime(feed.lastPost.createdAt)}
              </span>
            )}
          </span>
          <span className="flex items-center gap-2">
            <span className={cx("min-w-0 flex-1 truncate text-[12px]", running && !feed.lastPost ? "text-working" : feed.unread ? "text-fg" : "text-muted")}>{preview}</span>
            {feed.unread > 0 ? <UnreadBadge n={feed.unread} /> : feed.pinned !== undefined && !feed.archived && <Pin className="size-3 shrink-0 rotate-45 text-muted/70" aria-label={t("team.pinned")} />}
          </span>
        </span>
      </Link>
      <MoreButton label={t("channelMenu.open", { title: feed.title })} open={menuOpen} onOpen={(anchor) => menu.toggle(feed.id, anchor)} className="inset-y-0 right-1.5 my-auto" />
    </div>
  );
}

export function ChannelList({ activeId, onNavigate }: { activeId?: string; onNavigate?: () => void }) {
  const list = useStore(feeds);
  const [, navigate] = useLocation();
  const menu = useChannelMenu();
  const [archiveOpen, setArchiveOpen] = useState(false);
  useEffect(() => ensureFeeds(), []);
  const active = list && feedOrder(list.filter((f) => !f.archived));
  const archived = list?.filter((f) => f.archived) ?? [];
  // An archived channel opened (a link, the address bar) shows the archive; an empty archive closes.
  const openArchived = !!activeId && archived.some((f) => f.id === activeId);
  useEffect(() => {
    if (openArchived) setArchiveOpen(true);
  }, [openArchived]);
  useEffect(() => {
    if (archiveOpen && list && !archived.length) setArchiveOpen(false);
  }, [archiveOpen, list, archived.length]);
  const create = () => {
    onNavigate?.();
    startSetup("feed", navigate).catch((e) => toast(errorText(e), "error"));
  };
  return (
    <>
      {!list && (
        <div className="flex justify-center py-6">
          <Spinner />
        </div>
      )}
      {active && !archiveOpen && (
        <>
          {active.map((f) => (
            <ChannelRow key={f.id} feed={f} active={f.id === activeId} menu={menu} onNavigate={onNavigate} />
          ))}
          <AddRow label={t("channel.new")} icon={<Plus className="size-4" />} onClick={create} />
          {archived.length > 0 && <ArchiveRow n={archived.length} onOpen={() => setArchiveOpen(true)} />}
          {active.length === 0 && !archived.length && <p className="px-3 pt-2 text-xs leading-relaxed text-muted">{t("channel.emptyHint")}</p>}
        </>
      )}
      {archiveOpen && (
        <>
          <ArchiveHeader onBack={() => setArchiveOpen(false)} />
          {archived.map((f) => (
            <ChannelRow key={f.id} feed={f} active={f.id === activeId} menu={menu} onNavigate={onNavigate} />
          ))}
          <p className="px-3 pt-2 text-xs leading-relaxed text-muted">{t("team.channelsArchiveHint")}</p>
        </>
      )}
      {menu.element}
    </>
  );
}
