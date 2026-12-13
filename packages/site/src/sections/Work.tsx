// After the hub's mechanisms: where it all runs (your computers, your plans); after the security section: three ways
// of working with the same agents, and the personal side of the team as a grid of small cards. `Who` is the actor of a
// timeline's step (the flows, the audience pages).

import type { ReactNode } from "react";
import { useI18n, type MessageKey } from "../i18n";
import { OwlMark } from "../components/icons";
import { DemoChip, DocsLink, SeeAlso, type DocSlug } from "../components/DemoChip";
import { AttentionDiagram, BrainsDiagram, Face, WindowDiagram } from "../components/Diagrams";
import { Heading, Section } from "../components/Section";
import type { ChapterId } from "../demo/protocol";
import { LOGOS } from "../logos";

/** Where it runs: the brains in order and the computers on one side, then four cards with the rules of it. */
export function Machines() {
  const { t } = useI18n();
  const cards: Array<["brains" | "nodes" | "replica" | "home", string[]]> = [
    ["brains", ["Claude Code", "Codex", "Kimi Code"]],
    ["nodes", ["macOS", "Windows", "Linux", "policy.json"]],
    ["replica", ["piomio replica join"]],
    ["home", ["Apache-2.0", "Markdown", "vault://"]],
  ];
  return (
    <Section id="machines">
      <div className="grid items-center gap-10 lg:grid-cols-12 lg:gap-14">
        <div className="lg:col-span-5">
          <Heading eyebrow={t("machines.eyebrow")} title={t("machines.title")} lead={t("machines.lead")} />
          <div className="reveal mt-7">
            <SeeAlso demo={["machines"]} docs="machines" />
          </div>
        </div>
        <div className="reveal lg:col-span-7">
          <BrainsDiagram />
        </div>
      </div>
      <div className="mt-12 grid gap-3 sm:grid-cols-2 lg:mt-16 lg:grid-cols-4">
        {cards.map(([id, tags]) => (
          <article key={id} className="reveal flex flex-col rounded-2xl bg-surface p-5 edge">
            <h3 className="text-[16.5px] leading-tight font-semibold tracking-[-0.015em] text-balance">{t(`machines.${id}.title`)}</h3>
            <p className="mt-2 text-[14.5px] leading-relaxed text-fg-2">{t(`machines.${id}.text`)}</p>
            <div className="mt-auto flex flex-wrap gap-1.5 pt-5">
              {tags.map((tag) => (
                <span key={tag} className="rounded-md bg-surface-2 px-2 py-1 font-mono text-[11.5px] text-fg-2">
                  {tag}
                </span>
              ))}
            </div>
          </article>
        ))}
      </div>
    </Section>
  );
}

type Actor = "person" | "hub" | "leo" | "bit";

/** Who acted in a step of a timeline: the person as a dark tag, the hub with its mark, a teammate with its face. */
export function Who({ who }: { who: Actor | "pio" }) {
  const { t } = useI18n();
  if (who === "hub")
    return (
      <span className="inline-flex items-center gap-1.5 text-[13.5px] font-semibold">
        <OwlMark size={18} />
        {t("task.hub")}
      </span>
    );
  if (who === "person") return <span className="inline-flex items-center rounded-md bg-fg px-2 py-0.5 text-[12.5px] font-semibold text-bg">{t("name.person")}</span>;
  return (
    <span className="inline-flex items-center gap-1.5 text-[13.5px] font-semibold">
      <Face who={who} size={18} />
      {t(`name.${who}`)}
    </span>
  );
}

/**
 * Three ways of working with the same agents: a chat tab, an agent in a terminal, a task in Piomio. A table on a wide
 * screen, one card per question on a phone.
 */
export function Ways() {
  const { t } = useI18n();
  const rows = ["moves", "done", "asks", "spend", "parallel"] as const;
  const cols = ["chat", "terminal", "piomio"] as const;
  return (
    <Section id="ways">
      <Heading eyebrow={t("ways.eyebrow")} title={t("ways.title")} lead={t("ways.lead")} center />
      <div className="reveal mx-auto mt-10 hidden max-w-[1120px] overflow-hidden rounded-2xl bg-surface edge md:block">
        <table className="w-full table-fixed border-collapse text-left">
          <thead>
            <tr>
              <td className="w-[21%]" />
              {cols.map((id) => (
                <th key={id} scope="col" className={`px-5 py-3.5 text-[14.5px] font-semibold ${id === "piomio" ? "bg-surface-2" : "text-muted"}`}>
                  <span className="inline-flex items-center gap-2">
                    {id === "piomio" && <OwlMark size={20} />}
                    {t(`ways.${id}`)}
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r} className="border-t border-hairline">
                <th scope="row" className="px-5 py-3.5 align-top text-[13.5px] font-medium text-muted">
                  {t(`ways.${r}`)}
                </th>
                {cols.map((id) => (
                  <td key={id} className={`px-5 py-3.5 align-top text-[14.5px] leading-snug ${id === "piomio" ? "bg-surface-2 font-medium text-fg" : "text-fg-2"}`}>
                    {t(`ways.${r}.${id}`)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mx-auto mt-10 flex max-w-[34rem] flex-col gap-3 md:hidden">
        {rows.map((r) => (
          <article key={r} className="reveal rounded-2xl bg-surface p-4 edge">
            <h3 className="eyebrow px-1">{t(`ways.${r}`)}</h3>
            <dl className="mt-2.5 flex flex-col gap-1">
              {cols.map((id) => (
                <div key={id} className={`flex items-baseline gap-4 rounded-lg px-3 py-2 text-[14.5px] leading-snug ${id === "piomio" ? "bg-surface-2 font-medium" : ""}`}>
                  <dt className="w-[38%] shrink-0 text-[13px] text-muted">{t(`ways.${id}`)}</dt>
                  <dd>{t(`ways.${r}.${id}`)}</dd>
                </div>
              ))}
            </dl>
          </article>
        ))}
      </div>
    </Section>
  );
}

type ChoreId = "morning" | "mail" | "teach" | "team" | "services" | "pages" | "channels" | "computer";

/** A chore's line of the app: who or what it is about, the words, and the button or the mark at its end. */
interface Scrap {
  face?: "pio" | "leo";
  logo?: string;
  badge?: boolean;
  press?: boolean;
  live?: boolean;
}

const CHORES: Array<{ id: ChoreId; demo: ChapterId[]; docs?: DocSlug; scrap: Scrap }> = [
  { id: "morning", demo: ["morning"], scrap: { face: "pio" } },
  { id: "mail", demo: ["mail", "send"], scrap: { press: true } },
  { id: "teach", demo: ["browser"], scrap: { badge: true } },
  { id: "team", demo: ["team"], scrap: { face: "leo", live: true } },
  { id: "services", demo: ["services"], scrap: { logo: "Notion", press: true } },
  { id: "pages", demo: ["pages"], scrap: { press: true } },
  { id: "channels", demo: ["channels"], scrap: { face: "leo" } },
  { id: "computer", demo: [], docs: "computer", scrap: { press: true } },
];

function ScrapLine({ id, scrap }: { id: ChoreId; scrap: Scrap }) {
  const { t } = useI18n();
  const logo = scrap.logo ? LOGOS.find((l) => l.name === scrap.logo)?.src : undefined;
  let mark: ReactNode = null;
  if (scrap.face) mark = <Face who={scrap.face} size={24} />;
  else if (logo) mark = <img src={logo} alt="" width={24} height={24} loading="lazy" className="size-6 shrink-0 rounded-md object-contain" />;
  return (
    <div className="flex h-[4.5rem] items-center gap-2.5 rounded-xl bg-canvas px-3 edge" aria-hidden="true">
      {mark}
      <p className="min-w-0 flex-1 text-[13px] leading-snug font-medium">
        <span className="line-clamp-2">{t(`personal.${id}.scrap`)}</span>
        <span className="mt-0.5 flex items-center gap-1.5 font-mono text-[11px] font-normal text-muted">
          {scrap.live && <span className="live-dot size-1.5 shrink-0 rounded-full" />}
          <span className="truncate">{t(`personal.${id}.note`)}</span>
        </span>
      </p>
      {scrap.badge && <span className="shrink-0 rounded-md bg-surface px-2 py-1 font-mono text-[11px] text-fg-2 edge">{t("personal.skill")}</span>}
      {scrap.press && <span className="inline-flex shrink-0 items-center rounded-lg bg-fg px-2.5 py-1 text-[12.5px] font-medium text-bg">{t(`personal.${id}.press` as MessageKey)}</span>}
    </div>
  );
}

/** The personal side: the same team does the chores, under the same approvals. Each card plays its chapter. */
export function Personal() {
  const { t } = useI18n();
  return (
    <Section id="personal" tone="canvas">
      <Heading eyebrow={t("personal.eyebrow")} title={t("personal.title")} lead={t("personal.lead")} />
      <div className="mt-10 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {CHORES.map(({ id, demo, docs, scrap }) => (
          <article key={id} className="reveal flex flex-col rounded-2xl bg-surface p-4 edge">
            <ScrapLine id={id} scrap={scrap} />
            <h3 className="mt-4 px-1 text-[16px] leading-tight font-semibold tracking-[-0.015em] text-balance">{t(`personal.${id}.title`)}</h3>
            <p className="mt-2 px-1 text-[14.5px] leading-relaxed text-fg-2">{t(`personal.${id}.text`)}</p>
            <div className="mt-auto flex flex-wrap items-center gap-2 px-1 pt-4">
              {demo.map((c) => (
                <DemoChip key={c} id={c} />
              ))}
              {docs && <DocsLink slug={docs} />}
            </div>
          </article>
        ))}
      </div>
    </Section>
  );
}

/** The app's own window: several conversations on screen, one search, answers where you are, pins and links. */
export function Window() {
  const { t } = useI18n();
  return (
    <Section id="window">
      <Heading eyebrow={t("window.eyebrow")} title={t("window.title")} lead={t("window.lead")} />
      <div className="mt-10 grid items-start gap-8 lg:grid-cols-12 lg:gap-12">
        <ul className="flex flex-col gap-6 lg:col-span-5">
          {(["p1", "p2", "p3", "p4"] as const).map((p) => (
            <li key={p} className="reveal">
              <h3 className="text-[16.5px] leading-tight font-semibold tracking-[-0.015em]">{t(`window.${p}.title`)}</h3>
              <p className="mt-2 text-[15px] leading-relaxed text-fg-2 text-pretty">{t(`window.${p}.text`)}</p>
            </li>
          ))}
        </ul>
        <div className="reveal lg:col-span-7">
          <div className="mx-auto w-full max-w-[680px] lg:mr-0">
            <WindowDiagram />
          </div>
          <div className="mt-4 flex justify-end">
            <DocsLink slug="chat" />
          </div>
        </div>
      </div>
    </Section>
  );
}

/**
 * How a request reaches the person: answered where they are, put off, or kept quiet. The demo's "Waiting for you"
 * chapter plays the first two: a card answered in the corner of another chat, and a question put off with "Later".
 */
export function Attention() {
  const { t } = useI18n();
  return (
    <Section id="attention" tone="canvas">
      <Heading eyebrow={t("attention.eyebrow")} title={t("attention.title")} lead={t("attention.lead")} />
      <div className="mt-10 grid items-start gap-8 lg:grid-cols-12 lg:gap-12">
        <div className="reveal lg:col-span-7">
          <div className="mx-auto w-full max-w-[680px] lg:ml-0">
            <AttentionDiagram />
          </div>
          <div className="mt-4">
            <SeeAlso demo={["waiting"]} docs="tasks" />
          </div>
        </div>
        <ul className="flex flex-col gap-6 lg:col-span-5">
          {(["p1", "p2", "p3", "p4"] as const).map((p) => (
            <li key={p} className="reveal">
              <h3 className="text-[16.5px] leading-tight font-semibold tracking-[-0.015em]">{t(`attention.${p}.title`)}</h3>
              <p className="mt-2 text-[15px] leading-relaxed text-fg-2 text-pretty">{t(`attention.${p}.text`)}</p>
            </li>
          ))}
        </ul>
      </div>
    </Section>
  );
}
