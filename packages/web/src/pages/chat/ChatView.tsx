// A conversation: top bar (agent and title, or a group's members), scrolling message list with history loading, composer.
// Files dropped anywhere on it go to the composer. What came while the person was reading above starts under a "New"
// line, and the button that leads to the latest message counts it; a dialog opened with unread messages opens at that
// line. An agent's empty dialog offers its typical requests as buttons.

import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Check, Paperclip, Pencil, X } from "lucide-react";
import type { Message } from "@piomio/shared";
import { useStore } from "../../lib/store";
import { stickAfterScroll } from "../../lib/stick";
import { goToPlace, keepPlace, placeIn, placeOf } from "../../lib/chat-place";
import { sawThrough, seenThrough } from "../../lib/read-through";
import { errorText } from "../../lib/api";
import { agents, ensureAgents, groups, loadMessages, loadOlder, showingDialog, team, updateConversation, useConversation, useConversationMessages } from "../../state/app";
import { newSince, unreadOf, unreadStart } from "../../lib/unread-line";
import { showDetails } from "../../state/prefs";
import { jumpToMessage, messageJumps } from "../../state/reply-navigation";
import { showChat } from "../../state/chat-on-screen";
import { messageInSearch, searchWithoutMessage } from "../../lib/attention";
import { useLocation, useSearch } from "wouter";
import { toast } from "../../state/toast";
import { addFiles } from "../../state/attachments";
import { Button, cx, EmptyState, ErrorNote, IconButton, Input, Spinner } from "../../components/ui";
import { AgentAvatar } from "../../components/AgentAvatar";
import { TopBar } from "../../components/Layout";
import { useComposerInsetRef } from "../../components/LiveViewWindow";
import { AgentHeader } from "./AgentHeader";
import { GroupFloor, GroupHeader } from "./GroupHeader";
import { ChatMenu } from "./DetailsToggle";
import { formatDate, formatRelative, t } from "../../i18n";
import { authorOf, messageShown, MessageView } from "./MessageView";
import { BrainWaitLine } from "./LiveStep";
import { pickToolRenderer } from "../../plugins/registry";
import { usePluginRegistry } from "../../plugins/slots";
import { LatestDraftCards } from "./AgentDraftCard";
import { Composer, useSend } from "./Composer";

/** Messages closer than this by one author read as one run. */
const GROUP_MS = 5 * 60_000;

function dayOf(iso: string): string {
  return new Date(iso).toDateString();
}

/** "Today", "Yesterday", or the weekday and date, in the interface language. */
function dayLabel(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const days = Math.round((new Date(today.toDateString()).getTime() - new Date(d.toDateString()).getTime()) / 86_400_000);
  const s = days === 0 || days === 1 ? formatRelative(-days, "day") : formatDate(d, { weekday: "long", day: "numeric", month: "long" });
  return s.charAt(0).toLocaleUpperCase() + s.slice(1);
}

function TitleEditor({ id, title }: { id: string; title: string }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(title);
  useEffect(() => setValue(title), [title]);
  if (!editing)
    return (
      <div className="flex min-w-0 items-center gap-1">
        <span className="truncate">{title}</span>
        <IconButton label={t("common.rename")} onClick={() => setEditing(true)} className="size-7 shrink-0">
          <Pencil className="size-3.5" />
        </IconButton>
      </div>
    );
  const save = async () => {
    setEditing(false);
    if (value.trim() && value.trim() !== title) {
      try {
        await updateConversation(id, { title: value.trim() });
      } catch (e) {
        toast(errorText(e), "error");
      }
    }
  };
  return (
    <form
      className="flex min-w-0 items-center gap-1"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <Input autoFocus value={value} onChange={(e) => setValue(e.target.value)} className="h-8 min-w-0" maxLength={120} />
      <IconButton label={t("common.save")} onClick={() => void save()} className="size-8 shrink-0">
        <Check className="size-4" />
      </IconButton>
      <IconButton label={t("common.cancel")} onClick={() => setEditing(false)} className="size-8 shrink-0">
        <X className="size-4" />
      </IconButton>
    </form>
  );
}

export function ChatView({
  conversationId,
  top,
  bottom,
  header = true,
  emptyHint,
  dock,
  placeholder,
}: {
  conversationId: string;
  /** Rendered above the messages (e.g. a task summary). */
  top?: ReactNode;
  /** Rendered after the messages (e.g. the setup card while no brain works). */
  bottom?: ReactNode;
  header?: boolean;
  emptyHint?: ReactNode;
  /** In place of the composer (an archived agent's dialog, where nobody writes). */
  dock?: ReactNode;
  /** The composer's hint, when the place has its own (a finished task: writing takes it up again). */
  placeholder?: string;
}) {
  const conv = useConversationMessages(conversationId);
  // A chat the latest conversations do not hold (quiet for weeks) is asked from the hub: its header, members and
  // read mark need it.
  const meta = useConversation(conversationId);
  const agentList = useStore(agents);
  const agentById = useMemo(() => new Map((agentList ?? []).map((a) => [a.id, a])), [agentList]);
  const latestDrafts = useMemo(() => {
    const m = new Map<string, string>();
    for (const msg of conv.messages) for (const p of msg.parts) if (p.type === "agent_draft") m.set(p.draftId, msg.id);
    return m;
  }, [conv.messages]);
  const scroller = useRef<HTMLDivElement>(null);
  // Left above the end a while ago (another chat was opened): the chat opens at that message, not at its end.
  const restore = useRef(placeOf(conversationId));
  const stick = useRef(restore.current === undefined);
  const placeFor = useRef(conversationId);
  if (placeFor.current !== conversationId) {
    placeFor.current = conversationId;
    restore.current = placeOf(conversationId);
    stick.current = restore.current === undefined;
  }
  const jumping = useRef(false);
  const prevHeight = useRef<number | null>(null);
  const content = useRef<HTMLDivElement>(null);
  const lastId = useRef<string | undefined>(undefined);
  const firstId = useRef<string | undefined>(undefined);
  const lastTop = useRef(0);
  const [showDown, setShowDown] = useState(false);
  // What the person has not seen yet: `seen` is the last message that was on screen at the bottom ("" before all of
  // them), `line` the message the "New" line stands above, `fresh` how many came since.
  const seen = useRef<string | undefined>(undefined);
  const [line, setLine] = useState<string | undefined>(undefined);
  const lineSeen = useRef(true);
  const [freshIn, setFreshIn] = useState({ id: "", n: 0 });
  const fresh = freshIn.id === conversationId ? freshIn.n : 0;
  const setFresh = (n: number) => setFreshIn((f) => (f.id === conversationId && f.n === n ? f : { id: conversationId, n }));
  const lineEl = useRef<HTMLDivElement>(null);
  // How much was unread when the dialog opened: read while rendering, before the read mark clears it. On a first
  // start without the device's copy the lists that carry the count come after the dialog: then it is taken once,
  // when they arrive, and the line waits for it.
  const unreadNow = unreadOf(conversationId, useStore(team), useStore(groups));
  const unreadAtOpen = useRef<{ id: string; n: number | undefined } | undefined>(undefined);
  if (unreadAtOpen.current?.id !== conversationId) {
    unreadAtOpen.current = { id: conversationId, n: unreadNow };
    seen.current = undefined;
    lineSeen.current = true;
  } else if (unreadAtOpen.current.n === undefined) unreadAtOpen.current.n = unreadNow;
  const unreadKnown = unreadAtOpen.current.n !== undefined;
  const openedAtLine = useRef<string | undefined>(undefined);
  const send = useSend(conversationId);
  const composerArea = useComposerInsetRef();
  const [dropping, setDropping] = useState(false);
  // dragenter/dragleave fire for every child the pointer crosses: count them.
  const dragDepth = useRef(0);
  // Dropped files go to the composer: without one (an archived agent's dialog) nothing is taken.
  const carriesFiles = (e: DragEvent) => !dock && [...e.dataTransfer.types].includes("Files");

  // Leaving the chat (another one opens here, or the page goes): where the person was reading stays with it.
  useLayoutEffect(
    () => () => {
      const el = scroller.current;
      if (el && restore.current === undefined) keepPlace(conversationId, stick.current ? undefined : placeIn(el));
    },
    [conversationId],
  );
  useEffect(() => {
    void loadMessages(conversationId);
    ensureAgents();
  }, [conversationId]);
  useEffect(() => showingDialog(conversationId), [conversationId]);
  useEffect(() => showChat({ conversationId }), [conversationId]);

  // A found message's address ("?m=<id>", the search): once the chat's latest page is in, the message comes into view
  // and lights up once if it is on that page, and the address is the chat's own again either way.
  const [path, navigate] = useLocation();
  const search = useSearch();
  const wanted = messageInSearch(search);
  const settled = conv.loaded && !conv.loading;
  useEffect(() => {
    if (!wanted || !settled) return;
    // A found message may be far up: the history is paged back to it (as a reply's quote does).
    void jumpToMessage(conversationId, wanted).then((found) => {
      if (!found) toast(t("message.originalUnavailable"), "info");
    });
    const rest = searchWithoutMessage(search);
    navigate(rest ? `${path}?${rest}` : path, { replace: true });
  }, [wanted, settled, conversationId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => messageJumps.on((event) => {
    if (event.conversationId !== conversationId) return;
    jumping.current = event.active;
    stick.current = false;
    prevHeight.current = null;
  }), [conversationId]);

  // Keep the view pinned to the bottom while new content streams in; keep position when older messages load.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    // The person's own new message brings the view down, wherever they were reading.
    const last = conv.messages[conv.messages.length - 1];
    if (!jumping.current && last && lastId.current !== undefined && last.id !== lastId.current && last.role === "user") stick.current = true;
    lastId.current = last?.id;
    // Older messages keep the place only once they are in: a reply streaming meanwhile changes the list too.
    const first = conv.messages[0]?.id;
    const prepended = first !== firstId.current;
    firstId.current = first;
    if (prevHeight.current !== null && prepended) {
      el.scrollTop += el.scrollHeight - prevHeight.current;
      prevHeight.current = null;
    } else if (prevHeight.current === null && stick.current) el.scrollTop = el.scrollHeight;
    else if (restore.current !== undefined && !jumping.current && conv.messages.length) {
      // Once, when the messages are in: what comes below afterwards leaves the view where it is. A place whose
      // message is not here any more (an older page that was let go) gives way to the end of the chat.
      if (!goToPlace(el, restore.current)) {
        stick.current = true;
        el.scrollTop = el.scrollHeight;
      }
      lastTop.current = el.scrollTop;
      restore.current = undefined;
    }
  }, [conv.messages]);

  // Content that grows after it rendered (plugin cards, images) and a list that shrinks (the phone's keyboard) keep
  // a pinned view at the bottom.
  useEffect(() => {
    const el = scroller.current;
    const inner = content.current;
    if (!el || !inner || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (stick.current && prevHeight.current === null) el.scrollTop = el.scrollHeight;
    });
    ro.observe(el);
    ro.observe(inner);
    return () => ro.disconnect();
  }, []);

  const older = () => {
    if (!scroller.current) return;
    prevHeight.current = scroller.current.scrollHeight;
    void loadOlder(conversationId).finally(() => {
      // If nothing was prepended the layout effect may not run; reset.
      setTimeout(() => (prevHeight.current = null), 50);
    });
  };

  /** The person is at the latest message: nothing is new any more; the line stays where it was until more comes. */
  const caughtUp = () => {
    seen.current = conv.messages[conv.messages.length - 1]?.id;
    lineSeen.current = true;
    setFresh(0);
  };

  /** How far down the person has read: the read mark follows the newest message that was whole on screen. */
  const reportSeen = () => {
    const el = scroller.current;
    // Not before the chat has settled where it opens: a chat with unread messages starts at its "New" line, and for a
    // moment before that the view stands at the very end.
    if (!el || !conv.loaded || openedAtLine.current !== conversationId || (!lineSeen.current && stick.current)) return;
    const view = el.getBoundingClientRect();
    const streaming = new Map(conv.messages.map((m) => [m.id, m] as const));
    const nodes = el.querySelectorAll<HTMLElement>("[data-message-id]");
    // From the end: the first one that ends in view is the answer, and the rest are above it.
    for (let i = nodes.length - 1; i >= 0; i--) {
      const m = streaming.get(nodes[i].dataset.messageId ?? "");
      if (!m) continue;
      const at = seenThrough([{ at: m.createdAt, bottom: nodes[i].getBoundingClientRect().bottom - view.top, streaming: m.status === "streaming" }], view.height);
      if (at) return sawThrough(conversationId, at);
    }
  };

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const fromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (!jumping.current) stick.current = stickAfterScroll(stick.current, lastTop.current, el);
    lastTop.current = el.scrollTop;
    setShowDown(fromBottom > 400);
    if (stick.current && fromBottom < 8) caughtUp();
    if (!jumping.current && el.scrollTop < 60 && conv.hasMore && !conv.loadingOlder && prevHeight.current === null) older();
    reportSeen();
  };

  const title = meta?.title || (meta?.kind === "main" ? t("chat.main") : t("chat.defaultTitle"));
  const editable = meta?.kind === "chat";
  const isGroup = meta?.kind === "group";
  const groupHint = isGroup ? t("group.emptyHint", { lead: agentById.get(meta.agentId)?.name ?? meta.agentId }) : undefined;
  const host = meta && !isGroup ? agentById.get(meta.agentId) : undefined;

  // Runs of messages by one author share a face and a name; a new day gets a chip. What was there when the chat opened
  // stands still; what arrives afterwards comes in with motion.
  const details = useStore(showDetails);
  const { contributions } = usePluginRegistry();
  const opened = useRef<Set<string> | null>(null);
  if (opened.current === null && conv.loaded) opened.current = new Set(conv.messages.map((m) => m.id));
  const rows = useMemo(() => {
    let prev: Message | undefined;
    return conv.messages.map((m) => {
      if (!messageShown(m, details, (tool) => !!pickToolRenderer(contributions, tool)?.inline)) return { m, grouped: false, day: undefined, shown: false };
      const day = dayOf(m.createdAt);
      const newDay = !prev || dayOf(prev.createdAt) !== day;
      const author = authorOf(m);
      const grouped = !newDay && !!prev && !!author && author === authorOf(prev) && Date.parse(m.createdAt) - Date.parse(prev.createdAt) < GROUP_MS;
      prev = m;
      return { m, grouped, day: newDay ? dayLabel(m.createdAt) : undefined, shown: true };
    });
  }, [conv.messages, details, contributions]);

  // The "New" line and the count. A dialog opened with unread messages gets its line above the first of them; later
  // the line moves to what comes while the person reads above. Their own message takes the line away.
  useLayoutEffect(() => {
    // The device's own copy shows first; what is unread comes with the hub's answer.
    if (!conv.loaded || conv.loading) return;
    const marks = rows.map((r) => ({ id: r.m.id, own: r.m.role === "user" && !r.m.agentId, shown: r.shown, counted: r.m.role !== "user" && r.m.status !== "streaming" && !r.m.quiet }));
    const last = marks[marks.length - 1];
    if (openedAtLine.current !== conversationId) {
      const unread = unreadAtOpen.current?.n;
      if (unread === undefined) return;
      openedAtLine.current = conversationId;
      const start = unreadStart(marks, unread);
      seen.current = start ? start.seen : last?.id;
      lineSeen.current = !start;
      setLine(start?.first);
      setFresh(start ? newSince(marks, start.seen).length : 0);
      return;
    }
    if (stick.current && !jumping.current && (lineSeen.current || last?.own)) {
      if (last?.own) setLine(undefined);
      lineSeen.current = true;
      seen.current = last?.id;
      setFresh(0);
      return;
    }
    const news = newSince(marks, seen.current);
    setFresh(news.length);
    if (news.length && lineSeen.current) {
      lineSeen.current = false;
      setLine(news[0].id);
    }
  }, [rows, conv.loaded, conv.loading, conversationId, unreadKnown]); // eslint-disable-line react-hooks/exhaustive-deps

  // Opened with unread messages that do not fit on the screen: the view starts at the line, not at the very end.
  useLayoutEffect(() => {
    const el = scroller.current;
    const at = lineEl.current;
    if (!el || !at || lineSeen.current || !stick.current) return;
    const top = at.getBoundingClientRect().top - el.getBoundingClientRect().top;
    if (top < 12) {
      stick.current = false;
      el.scrollTop += top - 12;
      lastTop.current = el.scrollTop;
    } else caughtUp();
    // Only when the line appears: later growth must not pull the view back to it.
  }, [line]); // eslint-disable-line react-hooks/exhaustive-deps

  // What is on screen without a scroll counts too: a short chat, a reply that arrives while the person is at the end.
  useEffect(reportSeen, [rows, line, conv.loaded, conversationId]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div
      className="relative flex h-full min-w-0 flex-1 flex-col"
      onDragEnter={(e) => {
        if (!carriesFiles(e)) return;
        e.preventDefault();
        dragDepth.current++;
        setDropping(true);
      }}
      onDragOver={(e) => {
        if (carriesFiles(e)) e.preventDefault();
      }}
      onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (!dragDepth.current) setDropping(false);
      }}
      onDrop={(e) => {
        if (!carriesFiles(e)) return;
        e.preventDefault();
        dragDepth.current = 0;
        setDropping(false);
        addFiles(conversationId, [...e.dataTransfer.files]);
      }}
    >
      {dropping && (
        <div className="pointer-events-none absolute inset-2 z-30 flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-accent/60 bg-bg/85 text-sm font-medium backdrop-blur-sm">
          <Paperclip className="size-6 text-muted" />
          {t("composer.dropHere")}
        </div>
      )}
      {header && (
        <TopBar>
          {meta && isGroup ? (
            <GroupHeader conv={meta} />
          ) : (
            <>
              {meta && <AgentHeader agentId={meta.agentId} settings={meta.kind !== "task"} />}
              {(editable || meta?.kind === "task") && (
                <div className="hidden min-w-0 flex-1 text-[13px] text-muted sm:block">{editable ? <TitleEditor id={conversationId} title={title} /> : <span className="block truncate">{title}</span>}</div>
              )}
            </>
          )}
          <ChatMenu />
        </TopBar>
      )}

      <div ref={scroller} onScroll={onScroll} className="chat-scroll relative min-h-0 flex-1 overflow-y-auto">
        <div ref={content} className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-3 pt-6 pb-4 sm:px-6">
          {top}
          {conv.hasMore && (
            <div className="flex justify-center">
              <Button size="sm" variant="ghost" onClick={older} loading={conv.loadingOlder}>
                {t("chat.loadOlder")}
              </Button>
            </div>
          )}
          {conv.error && !conv.messages.length && <ErrorNote onRetry={() => void loadMessages(conversationId, true)}>{conv.error}</ErrorNote>}
          {!conv.loaded && conv.loading && (
            <div className="flex justify-center py-10">
              <Spinner />
            </div>
          )}
          {conv.loaded && !conv.messages.length && !conv.error && (
            <div className="flex min-h-[46vh] flex-col justify-center">
              {host ? (
                <EmptyState
                  title={host.name}
                  art={
                    <AgentAvatar avatar={host.avatar} id={host.id} name={host.name} size={44} />
                  }
                  hint={
                    <>
                      {host.description && <span className="block">{host.description}</span>}
                      <span className="mt-2 block text-[13px] text-muted/80">{emptyHint ?? t("chat.emptyHint")}</span>
                    </>
                  }
                />
              ) : null}
              {host && !dock && !!host.starters?.length ? (
                <div className="animate-in mx-auto -mt-8 flex w-full max-w-md flex-col gap-1.5 px-6 pb-6" aria-label={t("chat.starters")}>
                  {host.starters.slice(0, 3).map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => send(s).catch((e) => toast(errorText(e), "error"))}
                      className="press group flex items-center gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-left text-[13px] text-fg shadow-card hover:border-muted/60 hover:bg-row-hover"
                    >
                      <span className="min-w-0 flex-1">{s}</span>
                      <ArrowUp className="size-3.5 shrink-0 text-muted opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
                    </button>
                  ))}
                </div>
              ) : null}
              {host ? null : (
                <EmptyState icon={isGroup ? "users" : "sparkles"} title={isGroup ? t("group.emptyTitle") : t("chat.empty")} hint={emptyHint ?? groupHint ?? t("chat.emptyHint")} />
              )}
            </div>
          )}
          <LatestDraftCards.Provider value={latestDrafts}>
            {rows.map(({ m, grouped, day }) => (
              <Fragment key={m.id}>
                {day && (
                  <div className="day-sep">
                    <span className="day-chip">{day}</span>
                  </div>
                )}
                {line === m.id && (
                  <div ref={lineEl} className="new-sep" role="separator" aria-label={t("chat.newLine")}>
                    <span>{t("chat.newLine")}</span>
                  </div>
                )}
                <MessageView message={m} agent={m.agentId ? agentById.get(m.agentId) : undefined} grouped={grouped} fresh={!!opened.current && !opened.current.has(m.id)} />
              </Fragment>
            ))}
          </LatestDraftCards.Provider>
          <BrainWaitLine conversationId={conversationId} />
          {isGroup && <GroupFloor conversationId={conversationId} />}
          {bottom}
        </div>
        {(showDown || fresh > 0) && (
          <button
            type="button"
            onClick={() => {
              stick.current = true;
              scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" });
            }}
            aria-label={fresh > 0 ? t("chat.toLatestNew", { n: fresh }) : t("chat.scrollDown")}
            title={fresh > 0 ? t("chat.toLatestNew", { n: fresh }) : t("chat.scrollDown")}
            className={cx(
              // Above the floating "waiting" card when it stands in this corner (components/AttentionDock.tsx).
              "glass press animate-pop sticky bottom-[calc(0.75rem+var(--owl-dock,0px))] left-full mr-4 ml-auto flex h-9 min-w-9 items-center justify-center gap-1.5 rounded-full border border-hairline shadow-pop hover:text-fg",
              fresh > 0 ? "px-3 text-fg" : "text-muted",
            )}
          >
            {fresh > 0 && <span className="text-[12px] font-semibold tabular-nums">{fresh > 99 ? "99+" : fresh}</span>}
            <ArrowDown className="size-4" />
          </button>
        )}
      </div>

      <div ref={composerArea} className="chat-dock relative shrink-0 px-3 pb-3 sm:px-6">
        <div className="pointer-events-none absolute inset-x-0 -top-6 h-6 bg-gradient-to-b from-transparent to-bg" aria-hidden />
        <div className="mx-auto w-full max-w-3xl">
          {/* With messages on screen the view sits at the latest one: the error is said there, not above the history. */}
          {conv.error && conv.messages.length > 0 && (
            <div className="mb-2">
              <ErrorNote onRetry={() => void loadMessages(conversationId, true)}>{conv.error}</ErrorNote>
            </div>
          )}
          {dock ?? <Composer key={conversationId} conversationId={conversationId} placeholder={placeholder} />}
        </div>
      </div>
    </div>
  );
}
