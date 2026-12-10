// Small diagrams for the feature blocks, drawn in the page's own look (words from the locales, so they translate). They
// show how a thing works, not the app's screens: the screens are in the demo at the top.

import type { ReactNode } from "react";
import { useI18n, type MessageKey } from "../i18n";
import { AgentFace, Bell, Brain, Check, FACE_COLORS, Globe, Home, Laptop, Mail, Pointer } from "./icons";

function Node({ title, sub, icon, tone = "plain", badge }: { title: string; sub: string; icon?: ReactNode; tone?: "plain" | "live" | "muted"; badge?: string }) {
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

const Down = () => <div className="mx-auto h-5 w-px bg-[repeating-linear-gradient(var(--muted)_0_3px,transparent_3px_6px)] opacity-70" aria-hidden="true" />;

const Frame = ({ children }: { children: ReactNode }) => <div className="rounded-2xl bg-canvas p-4 edge sm:p-5">{children}</div>;

const Label = ({ children }: { children: ReactNode }) => <p className="eyebrow">{children}</p>;

const FACES = [FACE_COLORS.teal, FACE_COLORS.violet, FACE_COLORS.blue, FACE_COLORS.pink, FACE_COLORS.orange, FACE_COLORS.green];

/** A teammate's face, as in the app: a flat circle with two eyes, its colour from the name. */
const Face = ({ name }: { name: string }) => <AgentFace size={30} color={FACES[[...name].reduce((n, c) => n + c.codePointAt(0)!, 0) % FACES.length]} />;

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

/** Teach mode in four steps. */
export function TeachFlow() {
  const { t } = useI18n();
  const steps = ["feature.teach.flow1", "feature.teach.flow2", "feature.teach.flow3", "feature.teach.flow4"] as const;
  return (
    <ol className="mt-6 grid grid-cols-2 gap-2">
      {steps.map((key, i) => (
        <li key={key} className="relative flex items-center gap-2.5 rounded-xl bg-surface px-3 py-2.5 text-[14px] font-medium edge">
          <span className="grid size-6 shrink-0 place-items-center rounded-md bg-fg font-mono text-[12px] font-medium text-bg">{i + 1}</span>
          <span className="leading-tight">{t(key)}</span>
        </li>
      ))}
    </ol>
  );
}

/** What teach mode leaves behind: a skill with your steps, your words, the clicks it may make alone and when it runs. */
export function SkillDiagram() {
  const { t } = useI18n();
  return (
    <Frame>
      <div className="rounded-xl bg-surface p-4 edge sm:p-5">
        <div className="flex items-center gap-3">
          <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-surface-2 text-fg edge">
            <Pointer size={17} />
          </span>
          <div className="min-w-0">
            <p className="text-[16px] leading-tight font-semibold tracking-[-0.015em]">{t("diagram.skill.title")}</p>
            <p className="mt-0.5 text-[13px] text-fg-2">{t("diagram.skill.learned")}</p>
          </div>
          <span className="ml-auto shrink-0 rounded-md bg-surface-2 px-2 py-1 font-mono text-[11px] text-fg-2">{t("diagram.skill.badge")}</span>
        </div>
        <div className="mt-5">
          <Label>{t("diagram.skill.steps")}</Label>
          <ol className="mt-2.5 flex flex-col gap-2">
            {([1, 2, 3, 4] as const).map((n) => (
              <li key={n} className="flex items-baseline gap-3 text-[14.5px] leading-snug">
                <span className="w-4 shrink-0 font-mono text-[12px] text-muted tabular-nums">{n}</span>
                {t(`diagram.skill.step${n}`)}
              </li>
            ))}
          </ol>
          <p className="mt-3 rounded-lg bg-surface-2 px-3 py-2.5 text-[13.5px] leading-snug text-fg-2 italic">{t("diagram.skill.said")}</p>
        </div>
        <div className="mt-5">
          <Label>{t("diagram.skill.alone")}</Label>
          <div className="mt-2.5 flex flex-wrap gap-2">
            {(["diagram.skill.click1", "diagram.skill.click2"] as const).map((key) => (
              <span key={key} className="inline-flex items-center gap-1.5 rounded-md bg-surface-2 px-2.5 py-1.5 text-[13px] font-medium text-fg edge">
                <Check size={13} />
                {t(key)}
              </span>
            ))}
          </div>
        </div>
        <p className="mt-5 flex items-center gap-2 border-t border-hairline pt-4 text-[14px] font-medium">
          <Bell size={15} className="text-muted" />
          {t("diagram.skill.runs")}
        </p>
      </div>
    </Frame>
  );
}

/** One phishing email on its way: it asks the agent to send invoices out, and the new address stops at your card. */
export function ApprovalDiagram() {
  const { t } = useI18n();
  return (
    <Frame>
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
        <Face name={t("diagram.approve.agent")} />
        <p className="min-w-0 text-[14.5px] leading-snug">
          <b className="font-semibold">{t("diagram.approve.agent")}</b> {t("diagram.approve.agentText")}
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

/** One message with three requests: Pio hands each to the right teammate, and the inbox goes on meanwhile. */
export function TeamDiagram() {
  const { t } = useI18n();
  const rows: Array<[MessageKey, MessageKey, MessageKey, boolean]> = [
    ["diagram.team.leo", "diagram.team.task1", "diagram.team.task1Status", true],
    ["diagram.team.pioName", "diagram.team.task2", "diagram.team.task2Status", false],
    ["diagram.team.pioName", "diagram.team.task3", "diagram.team.task3Status", false],
  ];
  return (
    <Frame>
      <div className="ml-auto max-w-[90%] rounded-xl bg-user-bubble px-3.5 py-2.5 text-[14.5px] leading-snug text-fg">
        <p className="mb-1 text-[12px] font-medium text-muted">{t("diagram.team.you")}</p>
        {t("diagram.team.request")}
      </div>
      <p className="mt-4 text-center font-mono text-[12px] text-muted">{t("diagram.team.pio")}</p>
      <Down />
      <ul className="flex flex-col gap-2">
        {rows.map(([who, task, status, live]) => (
          <li key={task} className="flex items-center gap-3 rounded-xl bg-surface px-3.5 py-2.5 edge">
            <Face name={t(who)} />
            <div className="min-w-0">
              <p className="text-[14.5px] leading-tight font-semibold">{t(task)}</p>
              <p className="mt-0.5 text-[12.5px] text-fg-2">{t(who)}</p>
            </div>
            <span className={`ml-auto flex shrink-0 items-center gap-1.5 text-[12.5px] font-medium ${live ? "text-fg" : "text-muted"}`}>
              {live ? <span className="live-dot size-1.5 rounded-full" /> : <Check size={13} />}
              {t(status)}
            </span>
          </li>
        ))}
      </ul>
      <div className="mt-3 flex items-center gap-3 rounded-xl bg-surface-3/60 px-3.5 py-2.5">
        <Face name={t("diagram.team.ada")} />
        <p className="min-w-0 text-[14px] font-semibold">{t("diagram.team.task4")}</p>
        <span className="ml-auto flex shrink-0 items-center gap-1.5 text-[12.5px] font-medium text-muted">
          <Check size={13} />
          {t("diagram.team.task4Status")}
        </span>
      </div>
    </Frame>
  );
}

/** What waits for you: a card in the corner of the chat you are in, and the same list in the Inbox. */
export function WaitingDiagram() {
  const { t } = useI18n();
  return (
    <Frame>
      <Label>{t("diagram.waiting.here")}</Label>
      <div className="mt-2.5 rounded-xl bg-surface p-3.5 edge">
        <div className="flex items-center gap-3">
          <Face name={t("diagram.waiting.leo")} />
          <p className="min-w-0 text-[14.5px] leading-snug">
            <b className="font-semibold">{t("diagram.waiting.leo")}</b> <span className="text-fg-2">{t("diagram.waiting.hereText")}</span>
          </p>
        </div>
        {/* The card in the corner: asked in another chat, answered here. */}
        <div className="mt-3.5 ml-auto max-w-[21rem] rounded-xl bg-surface p-3.5 shadow-[0_0_0_1px_var(--fg)]">
          <div className="flex items-center gap-2.5">
            <Face name={t("diagram.waiting.pio")} />
            <p className="min-w-0 text-[13px] leading-tight">
              <b className="font-semibold">{t("diagram.waiting.pio")}</b> <span className="text-muted">· {t("diagram.waiting.from")}</span>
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
            <Face name={t("diagram.waiting.ada")} />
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
          <Face name={t("diagram.waiting.leo")} />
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

/** A project task at your decision: its stages, the coder's choice with its pick, what done means, where the time went. */
export function PipelineDiagram() {
  const { t } = useI18n();
  const stages: Array<[MessageKey, "done" | "live" | "ahead" | "next"]> = [
    ["diagram.pipeline.s1", "done"],
    ["diagram.pipeline.s2", "done"],
    ["diagram.pipeline.s3", "live"],
    ["diagram.pipeline.s4", "ahead"],
    ["diagram.pipeline.s5", "next"],
  ];
  return (
    <Frame>
      <div className="rounded-xl bg-surface p-4 edge sm:p-5">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <p className="text-[16px] leading-tight font-semibold tracking-[-0.015em]">{t("diagram.pipeline.task")}</p>
          <span className="font-mono text-[11.5px] text-muted">piomio/catering-page</span>
        </div>
        <ol className="mt-4 flex flex-wrap gap-1.5">
          {stages.map(([key, state]) => (
            <li
              key={key}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[13px] font-medium ${
                state === "live" ? "bg-surface shadow-[0_0_0_1px_var(--fg)]" : state === "next" ? "bg-surface-2 text-muted edge" : "bg-surface-2 edge"
              }`}
            >
              {state === "live" ? <span className="live-dot size-1.5 rounded-full" /> : state !== "next" ? <Check size={13} className="text-muted" /> : null}
              {t(key)}
              {state === "ahead" && <span className="font-mono text-[11px] font-normal text-muted">{t("diagram.pipeline.ahead")}</span>}
            </li>
          ))}
        </ol>
        <div className="mt-5">
          <Label>{t("diagram.pipeline.choice")}</Label>
          <p className="mt-2 text-[14.5px] leading-snug font-semibold">{t("diagram.pipeline.question")}</p>
          <div className="mt-2.5 flex flex-wrap gap-2">
            <span className="inline-flex items-center gap-2 rounded-lg bg-surface px-3 py-1.5 text-[13.5px] font-medium shadow-[0_0_0_1px_var(--fg)]">
              {t("diagram.pipeline.optA")}
              <span className="font-mono text-[11px] font-normal text-fg-2">{t("diagram.pipeline.going")}</span>
            </span>
            <span className="inline-flex items-center rounded-lg bg-surface px-3 py-1.5 text-[13.5px] font-medium text-fg-2 edge">{t("diagram.pipeline.optB")}</span>
          </div>
        </div>
        <div className="mt-5">
          <Label>{t("diagram.pipeline.done")}</Label>
          <ul className="mt-2.5 flex flex-col gap-2">
            {(
              [
                ["diagram.pipeline.c1", "diagram.pipeline.c1proof", "npm test -- catering"],
                ["diagram.pipeline.c2", "diagram.pipeline.c2proof", undefined],
              ] as const
            ).map(([text, proof, command]) => (
              <li key={text} className="flex items-start gap-2.5 text-[14.5px] leading-snug">
                <Check size={14} className={`mt-0.5 shrink-0 ${command ? "text-fg" : "text-muted"}`} />
                <span className="min-w-0">
                  {t(text)}
                  <span className="mt-0.5 block text-[12.5px] text-fg-2">
                    {t(proof)}
                    {command && <span className="ml-1.5 font-mono text-[11.5px] text-muted">{command}</span>}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </div>
        <p className="mt-5 border-t border-hairline pt-4 font-mono text-[12px] text-muted">{t("diagram.pipeline.time")}</p>
      </div>
    </Frame>
  );
}
