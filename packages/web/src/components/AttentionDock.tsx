// The floating "waiting for you" card: when something waits in a chat that is not on screen, one compact card comes
// up in the corner of the view and is answered right there. One at a time, the oldest first, with "1 of N" when
// several wait. Closing it hides that item for this page only (it stays in the Inbox); it leaves by itself once the
// item is answered anywhere, while the Inbox is open (the list is there) and while the item's chat is on screen.
//
// It sits above the chat's composer, never over its send button; in a narrow view it is a small "N waiting" pill
// until it is clicked. A decision never comes up here: nobody is held up by it (lib/attention.ts: interrupts).

import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { useLocation } from "wouter";
import { dockView } from "../lib/attention";
import { mobileMode } from "../lib/mobile";
import { createStore, useStore } from "../lib/store";
import { agents } from "../state/app";
import { useAttention } from "../state/attention";
import { useChatsShown } from "../state/chat-on-screen";
import { panel } from "../state/panel";
import { t } from "../i18n";
import { AgentAvatar } from "./AgentAvatar";
import { AttentionCard } from "./AttentionCard";
import { composerInset, liveWindowCorner } from "./LiveViewWindow";
import { cx, IconButton } from "./ui";

/** Items closed on this page: gone with a reload. */
const closed = createStore<ReadonlySet<string>>(new Set());
/** A view narrower than this shows the pill first. */
const NARROW = 640;
/** What the chat's "to the latest" button rises by while the card stands in its corner (pages/chat/ChatView.tsx reads it). */
const LIFT = "--owl-dock";

export function AttentionDock() {
  const items = useAttention();
  const chats = useChatsShown();
  const [loc] = useLocation();
  const p = useStore(panel);
  const hidden = useStore(closed);
  const inset = useStore(composerInset);
  const liveCorner = useStore(liveWindowCorner);
  const team = useStore(agents);
  // The item shown and where it stood: when it goes, the one that took its place is shown.
  const [at, setAt] = useState<{ id?: string; was: number }>({ was: 0 });
  const [opened, setOpened] = useState(false);
  // Until the view is measured: a phone's is narrow, a wide window's is what the sidebar leaves.
  const [narrow, setNarrow] = useState(() => window.innerWidth - (window.innerWidth >= 768 ? 296 : 0) < NARROW);
  const frame = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<HTMLElement | null>(null);

  const view = useMemo(() => dockView(items ?? [], { hidden, onScreen: new Set(chats), loc, current: at.id, was: at.was }), [items, hidden, chats, loc, at]);
  const item = view.list[view.index];
  const inboxOpen = p.open && p.section === "notifications";
  const shown = !mobileMode && !!item && !inboxOpen;
  const pill = shown && narrow && !opened;
  // The agents' live view may hold the bottom right corner: then the card takes the left one.
  const left = liveCorner === "br";

  useEffect(() => {
    if (item && (item.id !== at.id || view.index !== at.was)) setAt({ id: item.id, was: view.index });
  }, [item, view.index, at]);
  // Nothing left to show: what comes next starts as the pill again.
  useEffect(() => {
    if (!view.list.length) setOpened(false);
  }, [view.list.length]);

  useEffect(() => {
    const el = frame.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setNarrow(el.clientWidth < NARROW));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // The chat's own button in that corner stays reachable: it stands above the card.
  useEffect(() => {
    const root = document.documentElement;
    if (left || !box || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => root.style.setProperty(LIFT, `${box.offsetHeight + 8}px`));
    ro.observe(box);
    return () => {
      ro.disconnect();
      root.style.removeProperty(LIFT);
    };
  }, [box, left]);

  const close = () => item && closed.set((s) => new Set(s).add(item.id));
  const step = (by: number) => {
    const next = view.list[(view.index + by + view.list.length) % view.list.length];
    if (next) setAt({ id: next.id, was: view.list.indexOf(next) });
  };
  const agent = item ? team?.find((a) => a.id === item.agentId) : undefined;

  return (
    <div ref={frame} className={cx("pointer-events-none absolute inset-x-0 z-30 flex px-2 sm:px-4", left ? "justify-start" : "justify-end")} style={{ bottom: Math.max(16, inset + 8) }}>
      {pill && (
        <button
          ref={setBox}
          type="button"
          onClick={() => setOpened(true)}
          className="glass press animate-pop pointer-events-auto flex h-9 items-center gap-2 rounded-full border border-hairline pr-3.5 pl-1.5 text-[13px] font-medium shadow-pop"
        >
          <AgentAvatar avatar={agent?.avatar} id={item.agentId} name={agent?.name} size={24} />
          {t("attention.pill", { n: view.list.length })}
        </button>
      )}
      {shown && !pill && (
        <div
          ref={setBox}
          role="region"
          aria-label={t("inbox.waiting")}
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key !== "Escape" || e.defaultPrevented) return;
            // Taken here: the panels beside the chat stay open.
            e.preventDefault();
            e.stopPropagation();
            close();
          }}
          className="animate-zoom pointer-events-auto flex max-h-[min(70vh,28rem)] w-full flex-col overflow-hidden rounded-2xl border border-hairline bg-surface shadow-pop outline-none focus-visible:ring-[3px] focus-visible:ring-fg/15 sm:w-[352px]"
        >
          <div className="min-h-0 overflow-y-auto">
            <AttentionCard
              key={item.id}
              item={item}
              compact
              tools={
                <IconButton label={t("attention.hide")} onClick={close} className="-my-1 -mr-1 size-6 shrink-0">
                  <X className="size-3.5" />
                </IconButton>
              }
            />
          </div>
          {view.list.length > 1 && (
            <div className="flex shrink-0 items-center gap-1 border-t border-hairline px-2 py-1 text-xs text-muted">
              <IconButton label={t("attention.previous")} onClick={() => step(-1)} className="size-6">
                <ChevronLeft className="size-3.5" />
              </IconButton>
              <span className="tabular-nums" aria-live="polite">
                {t("attention.position", { n: view.index + 1, total: view.list.length })}
              </span>
              <IconButton label={t("attention.following")} onClick={() => step(1)} className="size-6">
                <ChevronRight className="size-3.5" />
              </IconButton>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
