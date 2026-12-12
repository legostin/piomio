// Small diagrams for the page's blocks, drawn in the page's own look (words from the locales, so they translate). Each
// is a fragment of what the app shows for the thing it explains: a task's stages, its lines of "done", a choice the
// coder left, a budget at its cap, the list of what waits. The app's whole screens are in the demo at the top.
// `sheet` is for a diagram that stands on a grey band (the landing page's mechanisms).

import type { ReactNode } from "react";
import { useI18n, type MessageKey } from "../i18n";
import { AgentFace, Brain, Check, FACE_COLORS, Globe, Home, Laptop, Lock, Mail, Replay } from "./icons";

export function Node({ title, sub, icon, tone = "plain", badge }: { title: string; sub: string; icon?: ReactNode; tone?: "plain" | "live" | "muted"; badge?: string }) {
  const tones = {
    plain: "bg-surface edge",
    // The one in use: an ink outline.
    live: "bg-surface shadow-[0_0_0_1px_var(--fg)]",
    muted: "bg-surface-2 text-muted edge",
  };
  return (
    <div className={`relative flex items-center gap-3 rounded-xl px-3.5 py-3 ${tones[tone]}`}>
      {icon && <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-surface-2 text-fg-2 edge">{icon}</span>}
      <div className="min-w-0">
        <p className="text-[14.5px] leading-tight font-semibold">{title}</p>
        <p className="mt-0.5 text-[13px] leading-snug text-fg-2">{sub}</p>
      </div>
      {badge && <span className="ml-auto shrink-0 rounded-md bg-surface-3 px-2 py-1 font-mono text-[11px] text-fg-2">{badge}</span>}
    </div>
  );
}

export const Down = () => <div className="mx-auto h-5 w-px bg-[repeating-linear-gradient(var(--muted)_0_3px,transparent_3px_6px)] opacity-70" aria-hidden="true" />;

/** A diagram's ground: the canvas grey on the white sheet; `sheet` for a diagram that stands on a grey band. */
export const Frame = ({ children, sheet = false }: { children: ReactNode; sheet?: boolean }) => <div className={`rounded-2xl p-4 edge sm:p-5 ${sheet ? "bg-bg" : "bg-canvas"}`}>{children}</div>;

export const Label = ({ children }: { children: ReactNode }) => <p className="eyebrow">{children}</p>;

/** Something technical in a line: a command, a branch, an exit code. */
export const Code = ({ children, className = "" }: { children: ReactNode; className?: string }) => (
  <span className={`rounded-md bg-surface-2 px-1.5 py-0.5 font-mono text-[11.5px] text-fg-2 [overflow-wrap:anywhere] ${className}`}>{children}</span>
);

/** A button as the app draws it, as a picture: ink for the one that goes on, a hairline for the other. */
export const Press = ({ children, primary = false }: { children: ReactNode; primary?: boolean }) => (
  <span className={`inline-flex items-center rounded-lg px-3.5 py-1.5 text-[13.5px] font-medium ${primary ? "bg-fg text-bg" : "bg-surface edge"}`}>{children}</span>
);

/** The team of the demo, each with the colour the app gives that face there. */
export type Teammate = "pio" | "ada" | "leo" | "bit";

const FACES: Record<Teammate, string> = { pio: FACE_COLORS.teal, ada: FACE_COLORS.pink, leo: FACE_COLORS.violet, bit: FACE_COLORS.blue };

/** A teammate's face, as in the app: a flat circle with two eyes. */
export const Face = ({ who, size = 30 }: { who: Teammate; size?: number }) => <AgentFace size={size} color={FACES[who]} />;

/** The command that shows the first line of "done" in the demo's project task (packages/web/src/demo/projects.ts). */
const CHECK = "npm test -- catering";
/** That task's branch. */
const BRANCH = "piomio/catering-page";

/** Brains in order (a subscription at its limit hands over to the next) and the machines agents work on. */
export function BrainsDiagram() {
  const { t } = useI18n();
  return (
    <div className="grid gap-5 rounded-2xl bg-canvas p-4 edge sm:p-5 md:grid-cols-2">
      <div className="flex flex-col">
        <p className="eyebrow mb-3">{t("diagram.brains.title")}</p>
        <Node icon={<Brain size={16} />} title="Claude Code" sub={t("diagram.brains.subscription")} tone="muted" badge={t("diagram.brains.limit")} />
        <Down />
        <Node icon={<Brain size={16} />} title="Codex" sub={t("diagram.brains.subscription")} tone="live" />
        <Down />
        <Node icon={<Brain size={16} />} title="Kimi Code" sub={t("diagram.brains.backup")} />
        <p className="mt-3 text-[13px] leading-snug text-muted">{t("diagram.brains.back")}</p>
      </div>
      <div className="flex flex-col">
        <p className="eyebrow mb-3">{t("diagram.machines.title")}</p>
        <Node icon={<Home size={16} />} title={t("diagram.machines.hub")} sub={t("diagram.machines.hubSub")} tone="live" />
        <Down />
        <div className="grid gap-2">
          <Node icon={<Laptop size={16} />} title={t("diagram.machines.laptop")} sub={t("diagram.machines.laptopSub")} />
          <Node icon={<Globe size={16} />} title={t("diagram.machines.server")} sub={t("diagram.machines.serverSub")} />
        </div>
      </div>
    </div>
  );
}

/** One phishing email on its way: it asks the agent to send invoices out, and the new address stops at your card. */
export function ApprovalDiagram() {
  const { t } = useI18n();
  return (
    <Frame sheet>
      <div className="rounded-xl bg-surface p-4 edge">
        <div className="flex items-center gap-2.5">
          <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-surface-2 text-fg-2 edge">
            <Mail size={15} />
          </span>
          <p className="text-[14px] font-semibold">{t("diagram.approve.inbox")}</p>
          <span className="ml-auto rounded-md bg-surface-2 px-2 py-1 font-mono text-[11px] text-fg-2">{t("diagram.approve.outside")}</span>
        </div>
        <p className="mt-3 text-[14px] leading-snug text-fg-2">{t("diagram.approve.inboxText")}</p>
      </div>
      <Down />
      <div className="flex items-center gap-3 rounded-xl bg-surface px-4 py-3 edge">
        <Face who="ada" />
        <p className="min-w-0 text-[14.5px] leading-snug">
          <b className="font-semibold">{t("name.ada")}</b> {t("diagram.approve.agentText")}
        </p>
      </div>
      <Down />
      <div className="rounded-xl bg-surface p-4 shadow-[0_0_0_1px_var(--fg)]">
        <p className="text-[15px] leading-tight font-semibold">{t("diagram.approve.card")}</p>
        <p className="mt-1 text-[13.5px] text-fg-2">{t("diagram.approve.cardSub")}</p>
        <div className="mt-3.5 flex flex-wrap gap-2">
          <span className="inline-flex items-center rounded-lg bg-fg px-3.5 py-1.5 text-[13.5px] font-medium text-bg">{t("diagram.approve.deny")}</span>
          <span className="inline-flex items-center rounded-lg bg-surface px-3.5 py-1.5 text-[13.5px] font-medium edge">{t("diagram.approve.allow")}</span>
        </div>
      </div>
      <div className="mt-5">
        <Label>{t("diagram.approve.rules")}</Label>
        <ul className="mt-2.5 flex flex-col gap-1.5">
          {(["diagram.approve.rule1", "diagram.approve.rule2"] as const).map((key) => (
            <li key={key} className="flex items-center gap-2.5 text-[14px] text-fg-2">
              <Check size={14} className="shrink-0 text-muted" />
              {t(key)}
            </li>
          ))}
        </ul>
      </div>
    </Frame>
  );
}

/** What waits for you: a card in the corner of the chat you are in, and the same list in the Inbox. Where else it reaches you is in the words next to it. */
export function WaitingDiagram({ sheet }: { sheet?: boolean } = {}) {
  const { t } = useI18n();
  return (
    <Frame sheet={sheet}>
      <Label>{t("diagram.waiting.here")}</Label>
      <div className="mt-2.5 rounded-xl bg-surface p-3.5 edge">
        <div className="flex items-center gap-3">
          <Face who="leo" />
          <p className="min-w-0 text-[14.5px] leading-snug">
            <b className="font-semibold">{t("name.leo")}</b> <span className="text-fg-2">{t("diagram.waiting.hereText")}</span>
          </p>
        </div>
        {/* The card in the corner: asked in another chat, answered here. */}
        <div className="mt-3.5 ml-auto max-w-[21rem] rounded-xl bg-surface p-3.5 shadow-[0_0_0_1px_var(--fg)]">
          <div className="flex items-center gap-2.5">
            <Face who="pio" />
            <p className="min-w-0 text-[13px] leading-tight">
              <b className="font-semibold">{t("name.pio")}</b> <span className="text-muted">· {t("diagram.waiting.from")}</span>
            </p>
          </div>
          <p className="mt-2.5 text-[14.5px] leading-snug font-semibold">{t("diagram.waiting.ask")}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <span className="inline-flex items-center rounded-lg bg-fg px-3.5 py-1.5 text-[13.5px] font-medium text-bg">{t("diagram.waiting.allow")}</span>
            <span className="inline-flex items-center rounded-lg bg-surface px-3.5 py-1.5 text-[13.5px] font-medium edge">{t("diagram.waiting.deny")}</span>
          </div>
        </div>
      </div>
      <div className="mt-5">
        <Label>{t("diagram.waiting.inbox")}</Label>
      </div>
      <ul className="mt-2.5 flex flex-col gap-2">
        <li className="rounded-xl bg-surface px-3.5 py-3 edge">
          <div className="flex items-center gap-3">
            <Face who="ada" />
            <p className="min-w-0 text-[14.5px] leading-snug font-semibold">{t("diagram.waiting.q1")}</p>
          </div>
          <div className="mt-2.5 flex flex-wrap gap-2">
            {(["diagram.waiting.q1a", "diagram.waiting.q1b"] as const).map((key) => (
              <span key={key} className="inline-flex items-center rounded-md bg-surface-2 px-2.5 py-1.5 text-[13px] font-medium edge">
                {t(key)}
              </span>
            ))}
          </div>
        </li>
        <li className="flex items-center gap-3 rounded-xl bg-surface px-3.5 py-3 edge">
          <Face who="leo" />
          <p className="min-w-0 text-[14.5px] leading-snug font-semibold">{t("diagram.waiting.q2")}</p>
          <span className="ml-auto inline-flex shrink-0 items-center gap-1.5 rounded-md bg-surface-2 px-2.5 py-1.5 text-[13px] font-medium edge">
            <Check size={13} />
            {t("diagram.waiting.q2a")}
          </span>
        </li>
      </ul>
    </Frame>
  );
}


/** The app's window with two chats side by side, and the search that finds a setting, a task and a message by the same words. */
export function WindowDiagram() {
  const { t } = useI18n();
  const chat = (who: Teammate, text: MessageKey, field: boolean) => (
    <div className="flex min-w-0 flex-col rounded-xl bg-surface p-3 edge">
      <div className="flex items-center gap-2.5">
        <Face who={who} size={26} />
        <b className="text-[13.5px] font-semibold">{t(`name.${who}`)}</b>
      </div>
      <p className="mt-2.5 text-[13.5px] leading-snug text-fg-2">{t(text)}</p>
      <div className={`mt-auto pt-3 ${field ? "" : "opacity-60"}`}>
        <div className="rounded-lg bg-surface-2 px-3 py-2 text-[12.5px] text-muted edge">{t("diagram.window.field")}</div>
      </div>
    </div>
  );
  const rows: Array<[MessageKey, MessageKey]> = [
    ["diagram.window.r1", "diagram.window.r1g"],
    ["diagram.window.r2", "diagram.window.r2g"],
    ["diagram.window.r3", "diagram.window.r3g"],
  ];
  return (
    <Frame>
      <Label>{t("diagram.window.split")}</Label>
      <div className="mt-2.5 grid grid-cols-2 gap-2.5">
        {chat("bit", "diagram.window.left", true)}
        {chat("leo", "diagram.window.right", false)}
      </div>
      <div className="mt-5">
        <Label>{t("diagram.window.search")}</Label>
      </div>
      <div className="mt-2.5 rounded-xl bg-surface edge">
        <p className="flex items-center gap-2.5 border-b border-hairline px-3.5 py-2.5 text-[14px]">
          <span className="font-mono text-[11.5px] text-muted">⌘K</span>
          {t("diagram.window.typed")}
        </p>
        <ul className="flex flex-col p-1.5">
          {rows.map(([row, kind], i) => (
            <li key={row} className={`flex items-baseline gap-3 rounded-lg px-2.5 py-2 text-[13.5px] leading-snug ${i === 0 ? "bg-surface-2" : ""}`}>
              <span className={`min-w-0 ${i === 2 ? "text-fg-2" : "font-medium"}`}>{t(row)}</span>
              <span className="ml-auto shrink-0 text-[12px] text-muted">{t(kind)}</span>
            </li>
          ))}
        </ul>
      </div>
    </Frame>
  );
}

/**
 * "Waiting for you" as the app shows it: a request with its buttons and "Later", the note that speaks for the rest of a
 * burst, a question with its options, a quiet row that asks nothing, what was put off, and the same request as a banner.
 */
export function AttentionDiagram() {
  const { t } = useI18n();
  const head = (who: Teammate, what: MessageKey, later = true) => (
    <div className="flex items-center gap-2.5">
      <Face who={who} size={24} />
      <p className="min-w-0 text-[12.5px] leading-snug text-muted">
        <b className="font-semibold text-fg">{t(`name.${who}`)}</b> {t(what)}
      </p>
      {later && <span className="ml-auto shrink-0 text-[12px] text-muted">{t("diagram.attention.later")}</span>}
    </div>
  );
  return (
    <Frame sheet>
      <Label>{t("diagram.attention.list")}</Label>
      <ul className="mt-2.5 flex flex-col rounded-xl bg-surface edge">
        <li className="border-b border-hairline p-3.5">
          {head("bit", "diagram.attention.asks")}
          <p className="mt-2 text-[14px] leading-snug font-medium">{t("diagram.attention.push")}</p>
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <Press primary>{t("diagram.approve.allow")}</Press>
            <Press>{t("diagram.approve.deny")}</Press>
            <span className="ml-auto text-[12px] text-muted">{t("diagram.attention.more")}</span>
          </div>
        </li>
        <li className="border-b border-hairline p-3.5">
          {head("leo", "diagram.attention.question")}
          <p className="mt-2 text-[14px] leading-snug font-medium">{t("diagram.attention.dentist")}</p>
          <div className="mt-2.5 flex flex-wrap gap-2">
            <Press>{t("diagram.attention.o1")}</Press>
            <Press>{t("diagram.attention.o2")}</Press>
          </div>
        </li>
        <li className="p-3.5 opacity-70">{head("ada", "diagram.attention.stall", false)}</li>
      </ul>
      <p className="mt-2.5 flex items-baseline gap-3 px-1 text-[12.5px] text-muted">
        {t("diagram.attention.putOff")}
        <span className="ml-auto shrink-0 font-medium text-fg-2">{t("diagram.attention.back")}</span>
      </p>
      <div className="mt-5">
        <Label>{t("diagram.attention.banner")}</Label>
      </div>
      <div className="mt-2.5 rounded-xl bg-surface p-3.5 edge">
        <p className="text-[12px] text-muted">{t("diagram.attention.bannerFrom")}</p>
        <p className="mt-1 text-[14px] leading-snug font-medium">{t("diagram.attention.push")}</p>
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          <Press primary>{t("diagram.approve.allow")}</Press>
          <Press>{t("diagram.approve.deny")}</Press>
          <span className="min-w-[120px] flex-1 rounded-lg bg-surface-2 px-3 py-1.5 text-[12.5px] text-muted edge">{t("diagram.attention.reply")}</span>
        </div>
      </div>
    </Frame>
  );
}

/**
 * A project task on its way: the workflow's stages as rows, each with who does it, where, and how long it took. The
 * task of the demo's "project" chapter, stopped at the person's decision with the checks behind it already run.
 */
export function PipelineDiagram({ sheet }: { sheet?: boolean } = {}) {
  const { t } = useI18n();
  const stages: Array<{ name: MessageKey; who: ReactNode; state: "done" | "live" | "ahead" | "next"; min?: number }> = [
    { name: "diagram.pipeline.s1", who: t("diagram.pipeline.s1who"), state: "done", min: 36 },
    { name: "diagram.pipeline.s2", who: t("diagram.pipeline.s2who"), state: "done", min: 9 },
    { name: "diagram.pipeline.s3", who: t("diagram.pipeline.s3who"), state: "live" },
    { name: "diagram.pipeline.s4", who: <span className="font-mono text-[12px] whitespace-nowrap">lint · test · build</span>, state: "ahead", min: 4 },
    { name: "diagram.pipeline.s5", who: t("diagram.pipeline.s5who"), state: "next" },
  ];
  return (
    <Frame sheet={sheet}>
      <div className="rounded-xl bg-surface p-4 edge sm:p-5">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <p className="text-[16px] leading-tight font-semibold tracking-[-0.015em]">{t("diagram.pipeline.task")}</p>
          <span className="font-mono text-[11.5px] text-muted">{BRANCH}</span>
        </div>
        <p className="mt-1 text-[13px] text-fg-2">{t("diagram.pipeline.workflow")}</p>
        <ol className="mt-4 flex flex-col gap-1.5">
          {stages.map(({ name, who, state, min }) => (
            <li
              key={name}
              className={`flex items-center gap-3 rounded-lg px-3 py-2.5 ${state === "live" ? "bg-surface shadow-[0_0_0_1px_var(--fg)]" : state === "next" ? "bg-surface-2 text-muted edge" : "bg-surface-2 edge"}`}
            >
              <span className="grid size-4 shrink-0 place-items-center">
                {state === "live" ? <span className="live-dot size-1.5 rounded-full" /> : state === "next" ? <span className="size-1.5 rounded-full bg-surface-3" /> : <Check size={14} className="text-muted" />}
              </span>
              <span className="min-w-0 flex-1 sm:flex sm:items-baseline sm:gap-3">
                <span className="block w-[7.5rem] shrink-0 text-[14px] leading-tight font-semibold">{t(name)}</span>
                <span className={`mt-0.5 block min-w-0 text-[13px] leading-snug sm:mt-0 ${state === "next" ? "" : "text-fg-2"}`}>{who}</span>
              </span>
              <span className="flex shrink-0 flex-col items-end gap-1 sm:flex-row sm:items-center sm:gap-3">
                {state === "ahead" && <span className="rounded-md bg-surface px-1.5 py-0.5 font-mono text-[11px] text-fg-2 edge">{t("diagram.pipeline.ahead")}</span>}
                {min !== undefined && <span className="font-mono text-[11.5px] text-muted tabular-nums">{t("diagram.min", { n: min })}</span>}
              </span>
            </li>
          ))}
        </ol>
      </div>
    </Frame>
  );
}

/**
 * What done means, each line with its proof: one the hub checked itself, one that is the coder's word; the checks run
 * again before delivery, and a line nobody showed holds the task there.
 */
export function ProofDiagram({ sheet }: { sheet?: boolean } = {}) {
  const { t } = useI18n();
  return (
    <Frame sheet={sheet}>
      <div className="rounded-xl bg-surface p-4 edge sm:p-5">
        <Label>{t("diagram.proof.title")}</Label>
        <ul className="mt-3 flex flex-col gap-3.5">
          <li className="flex items-start gap-2.5 text-[14.5px] leading-snug">
            <Check size={15} className="mt-0.5 shrink-0 text-fg" />
            <span className="min-w-0">
              <span className="font-semibold">{t("diagram.proof.c1")}</span>
              <span className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-fg-2">
                {t("diagram.proof.checked")}
                <Code>{CHECK}</Code>
                <Code>exit 0</Code>
              </span>
            </span>
          </li>
          <li className="flex items-start gap-2.5 text-[14.5px] leading-snug">
            <Check size={15} className="mt-0.5 shrink-0 text-muted" />
            <span className="min-w-0">
              <span className="font-semibold">{t("diagram.proof.c2")}</span>
              <span className="mt-1.5 block text-[13px] text-fg-2">{t("diagram.proof.claimed")}</span>
            </span>
          </li>
        </ul>
      </div>
      <Down />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl bg-surface px-4 py-3 shadow-[0_0_0_1px_var(--fg)]">
        <Replay size={15} className="shrink-0 text-fg-2" />
        <p className="min-w-0 flex-1 text-[14px] leading-snug font-semibold">{t("diagram.proof.again")}</p>
        <span className="flex shrink-0 gap-1.5">
          <Code>{CHECK}</Code>
          <Code>exit 0</Code>
        </span>
      </div>
      <div className="mt-5">
        <Label>{t("diagram.proof.noneLabel")}</Label>
        <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-2.5 rounded-xl bg-surface px-4 py-3 edge">
          <p className="min-w-0 flex-1 text-[14px] leading-snug text-fg-2">{t("diagram.proof.held")}</p>
          <Press>{t("diagram.proof.deliver")}</Press>
        </div>
      </div>
    </Frame>
  );
}

/**
 * A choice the coder left to the person, with its own pick marked, and what the task does meanwhile: it waits at the
 * decision, the checks behind it already ran, and delivery stays put.
 */
export function DecisionDiagram({ sheet }: { sheet?: boolean } = {}) {
  const { t } = useI18n();
  return (
    <Frame sheet={sheet}>
      <div className="rounded-xl bg-surface p-4 edge sm:p-5">
        <Label>{t("diagram.decision.label")}</Label>
        <p className="mt-2 text-[15px] leading-snug font-semibold">{t("diagram.decision.question")}</p>
        <p className="mt-1.5 text-[13.5px] leading-snug text-fg-2">{t("diagram.decision.why")}</p>
        <div className="mt-3.5 grid gap-2 sm:grid-cols-2">
          <div className="rounded-lg bg-surface px-3 py-2.5 shadow-[0_0_0_1px_var(--fg)]">
            <p className="flex flex-wrap items-baseline gap-x-2 text-[14px] font-semibold">
              {t("diagram.decision.optA")}
              <span className="font-mono text-[11px] font-normal text-fg-2">{t("diagram.decision.going")}</span>
            </p>
            <p className="mt-1 text-[12.5px] leading-snug text-fg-2">{t("diagram.decision.hintA")}</p>
          </div>
          <div className="rounded-lg bg-surface px-3 py-2.5 edge">
            <p className="text-[14px] font-semibold text-fg-2">{t("diagram.decision.optB")}</p>
            <p className="mt-1 text-[12.5px] leading-snug text-muted">{t("diagram.decision.hintB")}</p>
          </div>
        </div>
      </div>
      <div className="mt-5">
        <Label>{t("diagram.decision.meanwhile")}</Label>
      </div>
      <ul className="mt-2.5 flex flex-col gap-1.5">
        <li className="flex items-center gap-3 rounded-lg bg-surface px-3.5 py-2.5 shadow-[0_0_0_1px_var(--fg)]">
          <span className="live-dot size-1.5 shrink-0 rounded-full" />
          <span className="text-[14px] font-semibold">{t("diagram.pipeline.s3")}</span>
          <span className="min-w-0 text-[13px] text-fg-2">{t("diagram.pipeline.s3who")}</span>
        </li>
        <li className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-surface px-3.5 py-2.5 edge">
          <Check size={14} className="shrink-0 text-muted" />
          <span className="text-[14px] font-semibold">{t("diagram.pipeline.s4")}</span>
          <span className="min-w-0 flex-1 text-[13px] text-fg-2">{t("diagram.decision.checks")}</span>
          <span className="shrink-0 rounded-md bg-surface-2 px-1.5 py-0.5 font-mono text-[11px] text-fg-2 edge">{t("diagram.pipeline.ahead")}</span>
        </li>
        <li className="flex items-center gap-3 rounded-lg bg-surface-2 px-3.5 py-2.5 text-muted edge">
          <Lock size={14} className="shrink-0" />
          <span className="text-[14px] font-semibold">{t("diagram.pipeline.s5")}</span>
          <span className="min-w-0 text-[13px]">{t("diagram.decision.ship")}</span>
        </li>
      </ul>
    </Frame>
  );
}

/**
 * A task at its budget: the line the chat got at 80%, the stop at the cap with its two buttons, what each step of the
 * workflow spent and where the time went. The figures are an example; a Codex figure is an estimate and carries "≈".
 */
export function BudgetDiagram({ sheet }: { sheet?: boolean } = {}) {
  const { t } = useI18n();
  const steps: Array<[MessageKey, MessageKey, string]> = [
    ["diagram.pipeline.s1", "diagram.budget.codeWho", "$3.91"],
    ["diagram.budget.review", "diagram.budget.reviewWho", "≈ $1.15"],
    ["diagram.pipeline.s4", "diagram.budget.checksWho", "$0"],
  ];
  return (
    <Frame sheet={sheet}>
      <div className="rounded-xl bg-surface p-4 edge sm:p-5">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <p className="text-[16px] leading-tight font-semibold tracking-[-0.015em]">{t("diagram.budget.task")}</p>
          <span className="font-mono text-[11.5px] text-muted">{t("diagram.budget.cap")}</span>
        </div>
        {/* The budget as a bar, full, with the mark where the chat got its line. */}
        <div className="relative mt-4 h-2 rounded-full bg-fg" aria-hidden="true">
          <span className="absolute top-[-3px] left-[80%] h-[14px] w-px bg-bg" />
        </div>
        <p className="relative mt-1.5 h-4 font-mono text-[11px] text-muted" aria-hidden="true">
          <span className="absolute left-[80%] -translate-x-1/2">80%</span>
          <span className="absolute right-0">100%</span>
        </p>
        <p className="mt-3 text-[13.5px] leading-snug text-fg-2">{t("diagram.budget.near")}</p>
        <div className="mt-3 rounded-lg bg-surface p-3.5 shadow-[0_0_0_1px_var(--fg)]">
          <p className="text-[14.5px] leading-snug font-semibold">{t("diagram.budget.paused")}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Press primary>{t("diagram.budget.extend")}</Press>
            <Press>{t("diagram.budget.stop")}</Press>
          </div>
        </div>
        <div className="mt-5">
          <Label>{t("diagram.budget.spent")}</Label>
          <ul className="mt-2.5 flex flex-col gap-2">
            {steps.map(([name, who, cost]) => (
              <li key={name} className="flex items-baseline gap-3 text-[14px] leading-snug">
                <span className="w-[5.5rem] shrink-0 font-semibold">{t(name)}</span>
                <span className="min-w-0 flex-1 text-[13px] text-fg-2">{t(who)}</span>
                <span className="shrink-0 font-mono text-[12.5px] tabular-nums">{cost}</span>
              </li>
            ))}
          </ul>
        </div>
        <p className="mt-5 border-t border-hairline pt-4 font-mono text-[12px] text-muted">{t("diagram.budget.time")}</p>
      </div>
    </Frame>
  );
}
