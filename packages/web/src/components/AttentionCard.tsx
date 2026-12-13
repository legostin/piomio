// One thing that waits for the person, answered where it is shown (the Inbox, the floating card): who asks and what,
// then what its kind takes: yes or no, quick replies, a typed answer, a gate's approval. "Open" leads to its chat. An
// answer takes the item off the list at once (state/attention.ts), so the card has no "sending" state of its own.
// "Later" puts it off on every device: for an hour, or until the morning. A quiet row (an action auto mode stopped, a
// long wait for a brain) is the same card with less on it: "Allow" for the first, nothing to answer for the second.

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "wouter";
import { ArrowUp, Check, Circle, X } from "lucide-react";
import type { AttentionItem } from "@piomio/shared";
import { canPutAway, decisionOptions } from "../lib/attention";
import { formatDateTime, shortTime } from "../lib/format";
import { useStore } from "../lib/store";
import { agents, ensureAgents } from "../state/app";
import { allowStopped, answerApproval, answerBudget, answerGoal, answerReply, approveGate, chooseOption, confirmAll, putAway, putOff, replyDraft, setReplyDraft } from "../state/attention";
import { t } from "../i18n";
import { AgentAvatar } from "./AgentAvatar";
import { Button, cx, Spinner } from "./ui";

/** A quick reply, drawn as the chat draws them (pages/chat/ChatButtons.tsx). */
const OPTION = "press inline-flex min-h-8 items-center gap-1.5 rounded-lg border border-border bg-surface px-3 py-1 text-left text-[13.5px] font-medium text-fg select-none hover:border-muted/60 hover:bg-row-hover";

/** Text that may run long: two lines, the rest on a click. */
function Clamped({ text, mono }: { text: string; mono?: boolean }) {
  const [open, setOpen] = useState(false);
  const long = text.length > 110 || text.includes("\n");
  const look = mono
    ? "rounded-lg bg-surface-2 px-2.5 py-1.5 font-mono text-xs leading-relaxed whitespace-pre-wrap text-fg/90 [overflow-wrap:anywhere]"
    : "text-[13px] leading-snug whitespace-pre-line text-fg/75 [overflow-wrap:anywhere]";
  if (!long) return <div className={look}>{text}</div>;
  return (
    <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} title={open ? undefined : t("message.approval.showAll")} className={cx("block w-full text-left", look)}>
      <span className={open ? "block" : "line-clamp-2"}>{text}</span>
    </button>
  );
}

/** A one-line field for the answer: Enter sends, Shift+Enter breaks the line, and it grows to four lines. */
function ReplyField({ item, placeholder, onSent }: { item: AttentionItem; placeholder: string; onSent?: () => void }) {
  const [text, setText] = useState(() => replyDraft(item.id));
  const field = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [text]);
  const words = text.trim();
  const send = () => {
    if (!words) return;
    // The words stay with the item until the hub has them: an answer that did not go through finds them here again.
    void answerReply(item, words);
    onSent?.();
  };
  return (
    <div className="flex items-end gap-1.5">
      <textarea
        ref={field}
        rows={1}
        value={text}
        placeholder={placeholder}
        aria-label={placeholder}
        onChange={(e) => {
          setText(e.target.value);
          setReplyDraft(item.id, e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            send();
          }
        }}
        className="max-h-[94px] min-h-8 min-w-0 flex-1 resize-none rounded-lg border border-border bg-surface px-2.5 py-[5px] text-[13.5px] leading-5 text-fg transition placeholder:text-muted/70 focus:border-muted focus:ring-[3px] focus:ring-fg/10 focus:outline-none"
      />
      <button
        type="button"
        onClick={send}
        disabled={!words}
        title={t("composer.sendTitle")}
        aria-label={t("composer.send")}
        className={cx("press inline-flex size-8 shrink-0 items-center justify-center rounded-lg", words ? "candy" : "bg-surface-2 text-muted/60")}
      >
        <ArrowUp className="size-4" strokeWidth={2.4} />
      </button>
    </div>
  );
}

/** What already ran ahead of a gate, a line each: what the person decides on. */
function Evidence({ lines }: { lines: NonNullable<AttentionItem["evidence"]> }) {
  return (
    <ul className="flex flex-col gap-1">
      {lines.map((e, i) => (
        <li key={i} className="flex items-start gap-1.5 text-[12.5px] leading-snug">
          <span className="mt-px flex size-4 shrink-0 items-center justify-center" role="img" aria-label={t(`workflow.status.${e.status}`)} title={t(`workflow.status.${e.status}`)}>
            {e.status === "passed" ? (
              <Check className="size-3.5 text-success" strokeWidth={2.6} />
            ) : e.status === "failed" ? (
              <X className="size-3.5 text-danger" strokeWidth={2.6} />
            ) : e.status === "running" ? (
              <Spinner size={12} className="text-live-text" />
            ) : (
              <Circle className="size-2.5 text-muted/70" />
            )}
          </span>
          <span className="min-w-0 [overflow-wrap:anywhere]">
            <span className={cx("font-medium", e.status === "failed" && "text-danger")}>{e.label}</span>
            {e.summary && <span className="text-muted"> · {e.summary}</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** "Later" at the end of the top line: one click asks for how long, the next puts the item off. */
function Later({ item, onDone }: { item: AttentionItem; onDone?: () => void }) {
  const [open, setOpen] = useState(false);
  const look = "shrink-0 rounded font-medium hover:text-fg hover:underline";
  const go = (until: "hour" | "morning") => {
    void putOff(item, until);
    onDone?.();
  };
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} aria-expanded={false} title={t("attention.later.title")} className={look}>
        {t("attention.later")}
      </button>
    );
  }
  return (
    <>
      <button type="button" autoFocus onClick={() => go("hour")} className={cx(look, "text-fg")}>
        {t("attention.later.hour")}
      </button>
      <button type="button" onClick={() => go("morning")} className={cx(look, "text-fg")}>
        {t("attention.later.morning")}
      </button>
    </>
  );
}

/** What the card says after the agent's name, where the title alone would not tell what is asked. */
function caption(item: AttentionItem): string | undefined {
  if (item.kind === "approval") return t("attention.kind.approval");
  if (item.kind === "stop") return t("attention.kind.stop");
  if (item.kind === "stall") return t("attention.kind.stall");
  if (item.kind === "decision") return t("attention.kind.decision");
  if (item.kind === "secret") return t("attention.kind.secret");
  if (item.held) return t("attention.kind.held");
  if (item.budget) return t("attention.kind.budget");
  if (item.goal) return t("attention.kind.goal");
  return undefined;
}

export function AttentionCard({
  item,
  compact = false,
  tools,
  onDone,
}: {
  item: AttentionItem;
  /** The floating card: tighter, the face beside the name. */
  compact?: boolean;
  /** At the end of the top line, after "Open" (the floating card's own buttons). */
  tools?: ReactNode;
  /** The person answered it or went to its chat. */
  onDone?: () => void;
}) {
  const agent = useStore(agents)?.find((a) => a.id === item.agentId);
  useEffect(() => ensureAgents(), []);
  const says = caption(item);
  const approval = item.approval;
  const detail = approval?.ask?.detail && !item.title.includes(approval.ask.detail) ? approval.ask.detail : undefined;
  const decision = item.decision;
  const options = decision ? decisionOptions(item) : (item.options ?? []);
  const pick = (option: string) => {
    void chooseOption(item, option);
    onDone?.();
  };
  const act = (run: (item: AttentionItem) => Promise<boolean>) => {
    void run(item);
    onDone?.();
  };
  const face = <AgentAvatar avatar={agent?.avatar} id={item.agentId} name={agent?.name} size={compact ? 20 : 28} />;

  return (
    <div className={cx("flex items-start gap-3", compact ? "p-3" : "px-3 py-3")}>
      {!compact && face}
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex items-center gap-2 text-xs text-muted">
          {compact && face}
          <span className="min-w-0 flex-1 truncate">
            <span className="font-medium text-fg">{agent?.name ?? item.agentId}</span>
            {says && <span> {says}</span>}
            {!compact && (
              <span title={formatDateTime(item.createdAt)}>
                {" · "}
                {shortTime(item.createdAt)}
              </span>
            )}
          </span>
          {/* The floating card has "Later" as its corner button. */}
          {!compact && <Later item={item} onDone={onDone} />}
          {/* A notification's question, an agent's quick replies and a quiet row wait until answered or put away: looking is neither. */}
          {canPutAway(item) && (
            <button type="button" onClick={() => act(putAway)} className="shrink-0 rounded font-medium hover:text-fg hover:underline">
              {t("common.done")}
            </button>
          )}
          <Link href={item.path} onClick={onDone} className="shrink-0 rounded font-medium text-link hover:underline">
            {t("attention.open")}
          </Link>
          {tools}
        </div>

        <div className={cx("text-sm leading-snug font-medium [overflow-wrap:anywhere]", compact && "line-clamp-3")}>{item.title}</div>
        {/* A decision's body is its task's title: where the choice came up. */}
        {item.body && (decision ? <div className="-mt-1 truncate text-xs text-muted">{item.body}</div> : <Clamped text={item.body} />)}
        {detail && <Clamped text={detail} mono />}
        {decision?.why && <div className="text-xs leading-snug text-muted [overflow-wrap:anywhere]">{decision.why}</div>}
        {approval?.tainted && (
          <p role="note" className="text-xs leading-snug font-medium text-warning">
            {t("attention.tainted")}
          </p>
        )}
        {item.kind === "secret" && <p className="text-xs leading-snug text-muted">{t("attention.secret")}</p>}
        {item.gate && !!item.evidence?.length && <Evidence lines={item.evidence} />}

        {approval && (
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary" className="h-8" onClick={() => act((i) => answerApproval(i, "approve"))}>
              {t(approval.ask?.kind === "network" ? "message.network.once" : "message.approval.approve")}
            </Button>
            <Button variant="secondary" className="h-8" onClick={() => act((i) => answerApproval(i, "deny"))}>
              {t("message.approval.deny")}
            </Button>
            {!approval.once && !approval.ask?.listed && (
              <button type="button" className="ml-auto rounded px-1 py-1 text-xs font-medium text-muted hover:text-fg" onClick={() => act((i) => answerApproval(i, "approve", true))}>
                {t("message.approval.always")}
              </button>
            )}
            {approval.ask?.readWeb && (
              <button type="button" className="basis-full rounded px-1 py-1 text-left text-xs font-medium text-accent-text hover:underline" onClick={() => act((i) => answerApproval(i, "approve", false, true))}>
                {t("message.readWeb")}
              </button>
            )}
          </div>
        )}

        {/* Auto mode stopped it and the agent did nothing else: the same one-time yes as on its line in the chat. */}
        {item.stop && (
          <div className="flex">
            <Button variant="secondary" className="h-8" onClick={() => act(allowStopped)}>
              {t("message.approval.approve")}
            </Button>
            {item.stop.readWeb && (
              <button type="button" className="ml-2 rounded px-1 py-1 text-xs font-medium text-accent-text hover:underline" onClick={() => act((i) => allowStopped(i, true))}>
                {t("message.readWeb")}
              </button>
            )}
          </div>
        )}

        {options.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {options.map((o) => (
              <button key={o} type="button" onClick={() => pick(o)} className={OPTION}>
                {decision?.assumed === o && <Check className="size-3.5 shrink-0 text-muted" strokeWidth={2.6} />}
                <span className="[overflow-wrap:anywhere]">{o}</span>
                {decision?.assumed === o && <span className="shrink-0 text-[11px] font-normal text-muted">{t("attention.decision.assumed")}</span>}
              </button>
            ))}
          </div>
        )}

        {(item.gate || item.held) && !item.budget && (
          <div className="flex">
            <Button variant="primary" className="h-8" onClick={() => act(item.gate ? approveGate : confirmAll)}>
              {t(item.gate ? "flow.approve" : "attention.confirmAll")}
            </Button>
          </div>
        )}

        {item.goal && (
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary" className="h-8" onClick={() => act((i) => answerGoal(i, "approve"))}>
              {t("goals.start")}
            </Button>
            <Button variant="secondary" className="h-8" onClick={() => act((i) => answerGoal(i, "decline"))}>
              {t("goals.notNow")}
            </Button>
            <span className="ml-auto text-xs text-muted">{t(item.goal.kind === "explore" ? "goals.kind.explore" : "goals.kind.act")}</span>
          </div>
        )}

        {item.budget && (
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" className="h-8" onClick={() => act((i) => answerBudget(i, "extend"))}>
              {t(item.kind === "goal" ? "goals.addToday" : "flow.budget.extend", {
                more: "$" + (Number.isInteger(item.budget.step) ? item.budget.step : item.budget.step.toFixed(2)),
                usd: "$" + (Number.isInteger(item.budget.step) ? item.budget.step : item.budget.step.toFixed(2)),
              })}
            </Button>
            {!item.budget.declined && item.kind !== "goal" && (
              <Button variant="secondary" className="h-8" onClick={() => act((i) => answerBudget(i, "stop"))}>
                {t("flow.budget.stop")}
              </Button>
            )}
          </div>
        )}

        {/* Words to a task stopped at its budget would read as "continue": it takes the buttons only. */}
        {item.reply && !item.budget && (
          <ReplyField
            item={item}
            placeholder={t(item.gate ? "attention.reply.gate" : decision ? "attention.reply.decision" : "attention.reply")}
            onSent={onDone}
          />
        )}
      </div>
    </div>
  );
}
