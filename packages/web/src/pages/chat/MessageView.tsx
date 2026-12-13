// Rendering of one message and its parts. Plugins can override whole messages (chat.message) or tool cards
// (chat.toolResult); overrides run inside an error boundary that falls back to the core rendering.

import { ApprovalActions } from "./ApprovalActions";
import { ReadWebButton } from "./ReadWebButton";
import { NetworkApprovalCard } from "./NetworkApprovalCard";
import { memo, useState } from "react";
import { Check, CircleAlert, Copy, CornerUpLeft, FilePen, FileText, Mic, Play, ShieldAlert, SquareTerminal, X } from "lucide-react";
import type { AgentDef, ApprovalStatus, Message, MessagePart } from "@piomio/shared";
import { groupParts } from "../../lib/parts";
import { fileSize, formatDuration, formatTime } from "../../lib/format";
import { useStore } from "../../lib/store";
import { errorText } from "../../lib/api";
import { approvals } from "../../lib/approve";
import { selectReply } from "../../state/replies";
import { jumpToMessage } from "../../state/reply-navigation";
import { toast } from "../../state/toast";
import { showDetails } from "../../state/prefs";
import { openFile, openViewer } from "../../state/viewer";
import { fileHref, mediaKind, partKey } from "../../lib/gallery";
import { previewSrc, useCachedImage } from "../../lib/media-cache";
import { toolCall } from "../../lib/approval-summary";
import { Markdown } from "../../components/markdown";
import { Badge, Button, cx } from "../../components/ui";
import { AgentAvatar } from "../../components/AgentAvatar";
import { PluginBoundary } from "../../plugins/boundary";
import { pickMessageRenderer, pickToolRenderer } from "../../plugins/registry";
import { usePluginRegistry } from "../../plugins/slots";
import { ToolCard } from "./ToolCard";
import { PluginSetupCard, SecretRequestCard } from "../../components/SecretCards";
import { AgentDraftCard } from "./AgentDraftCard";
import { AgentProfileCard } from "./AgentProfileCard";
import { BrainLoginCard } from "../../components/BrainLoginCard";
import { BrainSetupCard } from "../../components/BrainSetupCard";
import { IntegrationChatCard } from "../../components/IntegrationCard";
import { ImagesCard } from "./ImagesCard";
import { NotificationCard } from "./NotificationCard";
import { MapCard } from "./MapCard";
import { NewsCard } from "./NewsCard";
import { CardsCard } from "./CardsCard";
import { Choices, FeedCard } from "./ChatButtons";
import { ThinkingCard } from "./ThinkingCard";
import { ThinkingMenuCard } from "./ThinkingMenu";
import { ArchiveCard } from "./ArchiveCard";
import { PageCard } from "./PageCard";
import { TaskLine } from "./TaskLine";
import { LiveStep } from "./LiveStep";
import { ModelBadge } from "./ModelBadge";
import { ConnectDeviceCard } from "./ConnectDeviceCard";
import { WidgetCard } from "./WidgetCard";
import { t, type MessageKey } from "../../i18n";
import { mobileMode } from "../../lib/mobile";
import { GoalCard } from "./GoalCard";
import { ReviewCard } from "../projects/review/ReviewCard";

const APPROVAL: Record<ApprovalStatus, { label: MessageKey; tone: "warning" | "success" | "danger" | "neutral" | "info" }> = {
  pending: { label: "approvalStatus.pending", tone: "warning" },
  approved: { label: "approvalStatus.approved", tone: "success" },
  denied: { label: "approvalStatus.denied", tone: "danger" },
  expired: { label: "approvalStatus.expired", tone: "neutral" },
  executed: { label: "approvalStatus.executed", tone: "success" },
  failed: { label: "approvalStatus.failed", tone: "danger" },
  blocked: { label: "approvalStatus.blocked", tone: "neutral" },
};

/** The card's words for what the agent asks: a plain headline in the viewer's language and the detail as is. */
function approvalWords(part: Extract<MessagePart, { type: "approval" }>): { headline: string; detail?: string; reason?: string; Icon: typeof ShieldAlert } {
  const ask = part.ask;
  switch (ask?.kind) {
    case "command":
      return {
        headline: ask.host ? t("message.approval.ask.commandNetwork", { host: ask.host }) : t("message.approval.ask.command"),
        detail: ask.detail,
        reason: ask.reason,
        Icon: SquareTerminal,
      };
    case "read":
      return { headline: t("message.approval.ask.read"), detail: ask.detail, Icon: FileText };
    case "write":
      return { headline: t("message.approval.ask.write"), detail: ask.detail, Icon: FilePen };
    default: {
      const call = toolCall(part.summary);
      return call ? { headline: t("message.approval.ask.tool", { tool: call.tool }), detail: call.input, Icon: ShieldAlert } : { headline: part.summary, Icon: ShieldAlert };
    }
  }
}

/** An action the person asked for in their own words: their words were the yes, so only a quiet line of what was done. */
function AskedLine({ part }: { part: Extract<MessagePart, { type: "approval" }> }) {
  const [open, setOpen] = useState(false);
  const failed = part.status === "failed";
  return (
    <button type="button" onClick={() => setOpen((v) => !v)} className="flex w-full max-w-md items-start gap-1.5 px-1 text-left text-xs leading-relaxed text-muted">
      {failed ? <X className="mt-0.5 size-3.5 shrink-0 text-danger" /> : <Check className={cx("mt-0.5 size-3.5 shrink-0", part.status === "executed" && "text-success")} />}
      <span className={cx("min-w-0 break-words", !open && "line-clamp-2")}>
        {part.summary}
        <span className="text-muted/70"> · {t(failed ? "message.approval.askedFailed" : "message.approval.asked")}</span>
      </span>
    </button>
  );
}

/** "Allow" on an action auto mode stopped: it goes through once, when the agent runs the same call again. */
function AllowStopped({ approvalId, readWeb = false }: { approvalId: string; readWeb?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const allow = async () => {
    setBusy(true);
    setError(null);
    try {
      if (!(await approvals.approve(approvalId))) setBusy(false);
    } catch (e) {
      setError(t("message.approval.failed", { error: errorText(e) }));
      setBusy(false);
    }
  };
  return (
    <div className="mt-3 flex flex-col gap-1.5">
      <Button variant="secondary" loading={busy} disabled={busy} onClick={() => void allow()}>
        {t("message.approval.approve")}
      </Button>
      {readWeb && <ReadWebButton approvalId={approvalId} disabled={busy} />}
      {error && (
        <div className="text-xs break-words text-danger" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}

function ApprovalCard({ part }: { part: Extract<MessagePart, { type: "approval" }> }) {
  if (part.ask?.kind === "network") return <NetworkApprovalCard part={part} />;
  if (part.asked) return <AskedLine part={part} />;
  const known = APPROVAL[part.status];
  const st = known ? { label: t(known.label), tone: known.tone } : { label: part.status, tone: "neutral" as const };
  // Auto mode stopped it: the same card, with the reviewer's reason and "Allow" instead of the question.
  const stopped = !!part.auto && part.status === "blocked";
  const pending = part.status === "pending" || stopped;
  const words = approvalWords(part);
  const { headline, detail, Icon } = words;
  const reason = words.reason ?? part.auto?.reason;
  const [open, setOpen] = useState(false);
  return (
    <div className={cx("w-full max-w-md rounded-2xl border bg-surface p-3.5 shadow-card", pending ? "border-warning/35 ring-4 ring-warning/8" : "border-hairline")}>
      <div className="flex items-start gap-2.5">
        <span className={cx("mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full", pending ? "bg-warning-soft text-warning" : "bg-surface-2 text-muted")}>
          <Icon className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-xs font-medium text-muted">
            {stopped ? t("message.approval.stopped") : pending ? t("message.approval.asks") : <Badge tone={st.tone}>{st.label}</Badge>}
          </div>
          <div className="mt-0.5 text-sm leading-snug font-semibold break-words">{headline}</div>
        </div>
      </div>
      {reason && <div className="mt-2 text-sm leading-relaxed break-words text-fg/80">{reason}</div>}
      {detail && (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          title={open ? undefined : t("message.approval.showAll")}
          className="mt-2 block w-full rounded-lg bg-surface-2 px-2.5 py-2 text-left font-mono text-xs leading-relaxed whitespace-pre-wrap text-fg/90 [overflow-wrap:anywhere]"
        >
          <span className={open ? "block" : "line-clamp-3"}>{detail}</span>
        </button>
      )}
      {stopped ? <AllowStopped approvalId={part.approvalId} readWeb={!!part.ask?.readWeb} /> : pending && <ApprovalActions approvalId={part.approvalId} always={!part.once} readWeb={!!part.ask?.readWeb} />}
    </div>
  );
}

function ErrorPart({ message }: { message: string }) {
  return (
    <div className="flex max-w-md items-start gap-2 rounded-2xl bg-danger-soft px-3.5 py-2.5 text-sm text-danger">
      <CircleAlert className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0 break-words whitespace-pre-wrap">{message}</span>
    </div>
  );
}

/** A line from the hub itself (a command's answer or hint): quiet and centred, not anyone speaking. */
function NotePart({ text }: { text: string }) {
  return <div className="mx-auto max-w-md px-3 py-1 text-center text-[13px] leading-snug text-muted break-words whitespace-pre-wrap">{text}</div>;
}

/**
 * A picture file's thumbnail: its preview from the hub (kept on this device), the file itself loading only in the
 * viewer. `data-full` names the file, so the viewer starts from this preview while the picture loads.
 */
function ChatImage({ href, alt }: { href: string; alt?: string }) {
  const src = useCachedImage(previewSrc(href));
  if (!src) return <span className="block h-48 w-64 max-w-full animate-pulse" />;
  return <img src={src} data-full={href} alt={alt} className="block max-h-72 max-w-full" decoding="async" />;
}

/**
 * A file in a message. A picture or a video is its own thumbnail and opens the viewer on the chat's media; any other
 * file is a chip that opens it in the app (a document in the document viewer, anything else saved: never a browser tab).
 */
function Attachment({ part, message, index }: { part: Extract<MessagePart, { type: "attachment" }>; message: Message; index: number }) {
  const href = fileHref(part.path);
  const media = part.kind === "voice" ? undefined : mediaKind(part.mimeType);
  const isAudio = part.mimeType?.startsWith("audio/");
  const voice = part.kind === "voice";
  const meta = [part.durationSec !== undefined ? formatDuration(part.durationSec) : undefined, part.size !== undefined ? fileSize(part.size) : part.mimeType].filter(Boolean).join(" · ");
  const key = partKey(message.id, index);
  const open = () => openViewer({ kind: "chat", conversationId: message.conversationId }, key);
  const label = t("viewer.open", { name: part.name || t("viewer.video") });
  if (media === "image") {
    return (
      <button type="button" data-media-key={key} onClick={open} aria-label={label} title={part.name} className="my-1.5 block max-w-full cursor-zoom-in overflow-hidden rounded-2xl border border-hairline bg-surface-2 outline-none focus-visible:ring-2 focus-visible:ring-accent">
        <ChatImage href={href} alt={part.name} />
      </button>
    );
  }
  if (media === "video") {
    return (
      <button type="button" data-media-key={key} onClick={open} aria-label={label} title={part.name} className="group relative my-1.5 block max-w-full overflow-hidden rounded-2xl border border-hairline bg-black outline-none focus-visible:ring-2 focus-visible:ring-accent">
        {/* The first frame as the thumbnail (#t: iOS draws none for preload=metadata otherwise). */}
        <video src={`${href}#t=0.1`} preload="metadata" muted playsInline className="pointer-events-none block max-h-72 min-h-32 max-w-full min-w-48" />
        <span className="absolute inset-0 flex items-center justify-center">
          <span className="flex size-12 items-center justify-center rounded-full bg-black/50 text-white ring-1 ring-white/20 backdrop-blur transition group-hover:scale-105">
            <Play className="size-5 translate-x-px fill-current" />
          </span>
        </span>
        {part.durationSec !== undefined && <span className="absolute right-2 bottom-2 rounded-md bg-black/55 px-1.5 py-0.5 text-[11px] font-medium text-white tabular-nums">{formatDuration(part.durationSec)}</span>}
      </button>
    );
  }
  return (
    <div className="my-1.5">
      {isAudio && <audio controls preload="none" src={href} className="mb-1 h-10 w-72 max-w-full" />}
      <button
        type="button"
        title={part.name || part.path}
        onClick={() => openFile({ src: href, download: fileHref(part.path, true), name: part.name || part.path.split("/").pop() || part.path, mimeType: part.mimeType, size: part.size })}
        className="press inline-flex max-w-full items-center gap-2 rounded-lg border border-hairline bg-surface py-1.5 pr-3.5 pl-2 text-sm text-fg hover:bg-surface-2"
      >
        <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-accent-soft text-accent-text">
          {voice ? <Mic className="size-3.5" /> : <FileText className="size-3.5" />}
        </span>
        <span className="min-w-0 truncate font-medium">{voice ? t("message.voice") : part.name || part.path}</span>
        {meta && <span className="shrink-0 text-xs text-muted">{meta}</span>}
      </button>
      {part.transcript && <p className="mt-1.5 max-w-prose whitespace-pre-wrap">{part.transcript}</p>}
    </div>
  );
}

/** The person's message this reply answers (a task's report after the talk moved on): a click scrolls to it. */
function ReplyQuote({ part, conversationId }: { part: Extract<MessagePart, { type: "reply_to" }>; conversationId: string }) {
  const [loading, setLoading] = useState(false);
  const jump = async () => {
    setLoading(true);
    try {
      if (!await jumpToMessage(conversationId, part.messageId)) toast(t("message.originalUnavailable"), "info");
    } catch (e) {
      toast(errorText(e), "error");
    } finally { setLoading(false); }
  };
  return (
    <button type="button" disabled={loading} onClick={() => void jump()} title={t("message.replyTo")}
      className="press flex max-w-full items-center gap-1.5 self-start rounded-md border-l-2 border-muted/50 bg-surface-2/80 py-1 pr-3 pl-2 text-left text-[13px] text-muted hover:text-fg disabled:opacity-50">
      <CornerUpLeft className="size-3.5 shrink-0" />
      <span className="min-w-0 truncate">{part.author && <span className="block font-semibold">{part.author === "User" ? t("message.you") : part.author}</span>}{part.text}</span>
    </button>
  );
}

function ReplyButton({ message, author }: { message: Message; author: string }) {
  if (message.role === "system" || message.status === "streaming" || message.quiet) return null;
  return <button type="button" onClick={() => selectReply(message, author)} aria-label={t("message.reply")} title={t("message.reply")}
    className="msg-reply -ml-1.5 inline-flex min-h-6 items-center gap-1 rounded-md px-1.5 text-xs text-muted hover:bg-row-hover hover:text-fg focus-visible:outline-accent mobile:min-h-8">
    <CornerUpLeft className="size-3.5" /><span>{t("message.reply")}</span>
  </button>;
}

/** An agent's words as text, for the clipboard: what it wrote, without cards and tool steps. */
function CopyMessage({ message }: { message: Message }) {
  const [done, setDone] = useState(false);
  if (message.role !== "assistant" || message.status === "streaming" || message.quiet) return null;
  const text = message.parts.flatMap((p) => (p.type === "text" && p.text.trim() ? [p.text.trim()] : [])).join("\n\n");
  if (!text) return null;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setDone(true);
      setTimeout(() => setDone(false), 1500);
    } catch (e) {
      toast(errorText(e), "error");
    }
  };
  return <button type="button" onClick={() => void copy()} aria-label={t("common.copy")} title={t("common.copy")}
    className="msg-reply inline-flex min-h-6 items-center gap-1 rounded-md px-1.5 text-xs text-muted hover:bg-row-hover hover:text-fg focus-visible:outline-accent mobile:min-h-8">
    {done ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}<span>{done ? t("common.copied") : t("common.copy")}</span>
  </button>;
}

function TypingDots() {
  return (
    <span className="msg-bubble inline-flex items-center gap-1.5 px-4 py-3" aria-label={t("message.typing")}>
      <span className="typing-dot size-[7px] rounded-full" />
      <span className="typing-dot size-[7px] rounded-full" />
      <span className="typing-dot size-[7px] rounded-full" />
    </span>
  );
}

/**
 * Without detailed mode the chat shows only what is meant for the person: answers, cards, errors, files.
 * Tool calls and results, and text in system messages (notes for the model, "[System] …"), are service details.
 */
function partShown(p: MessagePart, role: Message["role"], details: boolean): boolean {
  if (details) return true;
  if (p.type === "tool_call" || p.type === "tool_result") return false;
  return !(role === "system" && p.type === "text");
}

/** Whether the chat shows the message at all: a finished one with nothing for the person (only tool calls, a note for the model) is left out. */
/** `inline`: tools whose plugin line ("Remembered: …") is for the person, shown without the details mode. */
export function messageShown(message: Message, details: boolean, inline?: (tool: string) => boolean): boolean {
  return (
    message.status === "streaming" ||
    message.parts.some((p) => (p.type === "tool_call" && !details && !!inline?.(p.name)) || (p.type !== "reply_to" && partShown(p, message.role, details)))
  );
}

/** Who wrote it, for runs of messages: the person, an agent (or a teammate writing in a thread), or nobody (system). */
export function authorOf(message: Message): string | undefined {
  if (message.role === "system") return undefined;
  if (message.role === "user" && !message.agentId) return "user";
  return `agent:${message.agentId ?? ""}`;
}

function Parts({ message }: { message: Message }) {
  const { contributions } = usePluginRegistry();
  const details = useStore(showDetails);
  // Without the details mode, a plugin's inline lines ("Remembered: …") go under a finished message, after its words.
  const streaming = message.status === "streaming";
  const grouped = groupParts(message.parts);
  const inline = (it: (typeof grouped)[number]) => it.kind === "tool" && !!pickToolRenderer(contributions, it.call.name)?.inline;
  const items = details || streaming ? grouped : [...grouped.filter((it) => !inline(it)), ...grouped.filter(inline)];
  const lastPart = message.parts[message.parts.length - 1];
  return (
    <>
      {items.map((it, idx) => {
        // A plugin's inline line ("Remembered: …") is for the person: shown without the details mode.
        const plugin = it.kind === "tool" ? pickToolRenderer(contributions, it.call.name) : undefined;
        if (!details && it.kind !== "part" && !plugin?.inline) return null;
        if (it.kind === "part" && !partShown(it.part, message.role, details)) return null;
        if (it.kind === "tool") {
          const running = streaming && !it.result;
          const core = <ToolCard call={it.call} result={it.result} running={running} />;
          if (!plugin) return <div key={it.key}>{core}</div>;
          const C = plugin.component;
          return (
            <PluginBoundary key={it.key} pluginId={plugin.pluginId} fallback={core}>
              <C pluginId={plugin.pluginId} call={it.call} result={it.result} message={message} />
            </PluginBoundary>
          );
        }
        if (it.kind === "orphan_result") return <ToolCard key={it.key} result={it.result} />;
        const p = it.part;
        switch (p.type) {
          case "input_status":
            return <div key={it.key} role="status" className="px-1 text-xs text-muted">{t(`message.input.${p.state}`)}</div>;
          case "text": {
            const caret = streaming && idx === items.length - 1 && lastPart?.type === "text";
            return message.role === "user" && !message.agentId ? (
              <Markdown key={it.key} text={p.text} className="md-bubble" user />
            ) : (
              <Markdown key={it.key} text={p.text} className={cx(caret && "stream-caret")} />
            );
          }
          case "approval":
            return <ApprovalCard key={it.key} part={p} />;
          case "notification":
            return <NotificationCard key={it.key} part={p} taskId={message.taskId} />;
          case "error":
            return <ErrorPart key={it.key} message={p.message} />;
          case "note":
            return <NotePart key={it.key} text={p.text} />;
          case "attachment":
            return <Attachment key={it.key} part={p} message={message} index={it.index} />;
          case "images":
            return <ImagesCard key={it.key} items={p.items} messageId={message.id} part={it.index} conversationId={message.conversationId} />;
          case "map":
            return <MapCard key={it.key} part={p} />;
          case "secret_request":
            return <SecretRequestCard key={it.key} part={p} />;
          case "plugin_setup":
            return <PluginSetupCard key={it.key} pluginId={p.pluginId} />;
          case "agent_draft":
            return <AgentDraftCard key={it.key} draftId={p.draftId} messageId={message.id} />;
          case "agent_profile":
            return <AgentProfileCard key={it.key} agentId={p.agentId} />;
          case "brain_login":
            return <BrainLoginCard key={it.key} brainRef={p.ref} />;
          case "integration":
            return <IntegrationChatCard key={it.key} id={p.id} conversationId={message.conversationId} />;
          case "brain_setup":
            return <BrainSetupCard key={it.key} conversationId={message.conversationId} />;
          case "device_pairing":
            return <ConnectDeviceCard key={it.key} />;
          case "task":
            return <TaskLine key={it.key} taskId={p.taskId} text={p.text} reply={p.reply} from={message.agentId} />;
          case "reply_to":
            return <ReplyQuote key={it.key} part={p} conversationId={message.conversationId} />;
          case "news":
            return <NewsCard key={it.key} part={p} />;
          case "cards":
            return <CardsCard key={it.key} part={p} messageId={message.id} index={it.index} conversationId={message.conversationId} />;
          case "choices":
            return <Choices key={it.key} part={p} messageId={message.id} />;
          case "feed":
            return <FeedCard key={it.key} feedId={p.feedId} />;
          case "thinking":
            return p.focus ? <ThinkingMenuCard key={it.key} agentId={p.agentId} focus={p.focus} /> : <ThinkingCard key={it.key} agentId={p.agentId} />;
          case "agent_archive":
            return <ArchiveCard key={it.key} agentId={p.agentId} />;
          case "page":
            return <PageCard key={it.key} pageId={p.pageId} conversationId={message.conversationId} />;
          case "widget":
            return <WidgetCard key={it.key} part={p} message={message} />;
          case "review":
            return <ReviewCard key={it.key} reviewId={p.reviewId} />;
          case "goal":
            return <GoalCard key={it.key} goalId={p.goalId} />;
          default:
            return null;
        }
      })}
      {streaming && (items.length === 0 || items[items.length - 1].kind !== "part") && <LiveStep conversationId={message.conversationId} agentId={message.agentId} fallback={<TypingDots />} />}
    </>
  );
}

/** Where a person's message came from, before its time: nothing for the web UI, and on the phone nothing for the phone. */
function channelLabel(channel: string | undefined): string {
  if (!channel || channel === "web" || (channel === "app" && mobileMode)) return "";
  return `${channel === "app" ? t("message.fromPhone") : channel} · `;
}

/**
 * Core rendering of a message (also passed to chat.message overrides as `Default`). Yours is a flat grey bubble on the
 * right; an agent's words are plain text beside its face, its cards under them. `grouped`: the same author
 * wrote just before, so no face or name again. `fresh`: it arrived while the chat was open, so it comes in with motion.
 */
export const DefaultMessage = memo(function DefaultMessage({
  message,
  agentName,
  agent,
  grouped,
  fresh,
}: {
  message: Message;
  agentName?: string;
  agent?: AgentDef;
  grouped?: boolean;
  fresh?: boolean;
}) {
  const details = useStore(showDetails);
  const { contributions } = usePluginRegistry();
  const name = agentName ?? agent?.name ?? message.agentId ?? t("message.assistant");
  // A finished message with nothing for the person (only tool calls, or a note for the model) is not shown at all.
  if (!messageShown(message, details, (tool) => !!pickToolRenderer(contributions, tool)?.inline)) return null;
  // A teammate writing in a thread is a user-role message with its agent: it reads as that agent's message.
  if (message.role === "user" && !message.agentId) {
    return (
      <div className={cx("flex justify-end", grouped && "-mt-3.5")} data-message-id={message.id}>
        <div
          className={cx(
            "bubble-user relative flex max-w-[86%] flex-wrap items-end gap-x-2.5 px-3 py-1.5 text-[14px] leading-relaxed mobile:px-3.5 mobile:py-2 mobile:text-[15px] sm:max-w-[72%]",
            grouped && "is-grouped",
            fresh && "animate-send",
          )}
        >
          {/* The time sits on the last line when it fits there, as in a messenger. */}
          <div className="min-w-0">
            <Parts message={message} />
          </div>
          <div className="ml-auto translate-y-[2px] font-mono text-[10.5px] leading-5 whitespace-nowrap tabular-nums opacity-55">
            <ReplyButton message={message} author={t("message.you")} />
            {channelLabel(message.channel)}
            {formatTime(message.createdAt)}
          </div>
        </div>
      </div>
    );
  }
  if (message.role === "system") {
    return (
      <div className={cx("mx-auto w-full max-w-[640px] text-sm", fresh && "animate-in")} data-message-id={message.id}>
        <Parts message={message} />
      </div>
    );
  }
  const streaming = message.status === "streaming";
  return (
    <div className={cx("flex gap-2.5", grouped && "-mt-2.5", fresh && "animate-in")} data-message-id={message.id}>
      <div className="w-6 shrink-0">{!grouped && <AgentAvatar avatar={agent?.avatar} id={message.agentId} name={name} size={24} running={streaming} />}</div>
      <div className={cx("min-w-0 flex-1", grouped && "is-grouped")}>
        {!grouped && (
          <div className="mb-0.5 flex min-h-6 flex-wrap items-center gap-x-2 text-[13px] text-muted">
            <span className="font-semibold text-fg">{name}</span>
            {details && message.brainRef && <span className="font-mono text-[11px]">{message.brainRef}</span>}
            <span className="font-mono text-[11px] tabular-nums">{formatTime(message.createdAt)}</span>
            {/* Which brain, model and effort answered: said when tapped. */}
            {!streaming && <ModelBadge message={message} className="self-center" />}
          </div>
        )}
        <div className={cx("msg-parts text-[14px] leading-relaxed mobile:text-[15px]", grouped && "group/msg relative")}>
          <Parts message={message} />
          <div className="flex items-center gap-0.5 empty:hidden">
            <ReplyButton message={message} author={name} />
            <CopyMessage message={message} />
          </div>
          {/* A reply after another of the agent's: its mark shows on hover (the first one's is in the header). */}
          {grouped && !streaming && <ModelBadge message={message} className="absolute top-0 -right-1 opacity-0 transition-opacity group-hover/msg:opacity-100 focus-within:opacity-100" />}
        </div>
      </div>
    </div>
  );
});

function DefaultMessageForPlugins({ message }: { message: Message }) {
  return <DefaultMessage message={message} />;
}

export function MessageView({ message, agent, grouped, fresh }: { message: Message; agent?: AgentDef; grouped?: boolean; fresh?: boolean }) {
  const { contributions } = usePluginRegistry();
  const override = pickMessageRenderer(contributions, message);
  const core = <DefaultMessage message={message} agentName={agent?.name} agent={agent} grouped={grouped} fresh={fresh} />;
  if (!override) return core;
  const C = override.component;
  return (
    <PluginBoundary pluginId={override.pluginId} fallback={core}>
      <C pluginId={override.pluginId} message={message} Default={DefaultMessageForPlugins} />
    </PluginBoundary>
  );
}
