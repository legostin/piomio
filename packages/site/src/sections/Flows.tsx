// The worked examples (src/flows.ts): their cards on the landing page, and the page that goes through each one
// (/<lang>/flows/): what the person types, the steps by the clock, where the hub stops for them, what they get, the
// arithmetic, the same work by hand, what the flow does not do, and the docs sections that describe each mechanism.

import { useEffect, useRef, useState } from "react";
import { data } from "../data";
import { useI18n, type MessageKey, type T } from "../i18n";
import { ArrowRight, Check, Close, OwlMark, Play } from "../components/icons";
import { Rich } from "../components/Rich";
import { Heading } from "../components/Section";
import { DemoWindow } from "../demo/DemoWindow";
import { Story } from "../demo/Story";
import { FLOW_CHAPTERS, FLOW_STORIES } from "../demo/order";
import type { ChapterId } from "../demo/protocol";
import { DOCS, FLOWS, type DocRef, type Flow, type FlowAmount, type FlowId, type FlowStep } from "../flows";
import { Who } from "./Work";

const num = (i: number) => String(i + 1).padStart(2, "0");

/** A number of the ledger in the page's language: "45 min", "1 h 4 min", "8 s", "2". */
export function amount(t: T, a: FlowAmount): string {
  if ("h" in a) return `${t("flows.h", { n: a.h })} ${t("diagram.min", { n: a.min })}`;
  if ("min" in a) return t("diagram.min", { n: a.min });
  if ("sec" in a) return t("flows.sec", { n: a.sec });
  return String(a.n);
}

export const Chip = ({ children }: { children: string }) => <span className="rounded-md bg-surface-2 px-2 py-1 font-mono text-[11.5px] text-fg-2">{children}</span>;

/** On the landing page: one card per flow and a last one for the page with all of them. */
export function FlowsTeaser() {
  const { lang, t } = useI18n();
  const page = `${data.base}${lang}/flows/`;
  return (
    <section id="flows" className="relative border-t border-hairline py-16 sm:py-24">
      <div className="relative mx-auto max-w-[1320px] px-4 sm:px-6 lg:px-10">
        <Heading eyebrow={t("flows.home.eyebrow")} title={t("flows.home.title")} lead={t("flows.home.lead")} />
        <div className="mt-10 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {FLOWS.map((f, i) => (
            <a key={f.id} href={`${page}#${f.id}`} className="reveal group flex flex-col rounded-2xl bg-surface p-5 edge transition-colors hover:bg-surface-2">
              <span className="flex flex-wrap items-center gap-1.5">
                <span className="mr-1 font-mono text-[12.5px] text-muted tabular-nums">{num(i)}</span>
                {f.marks.map((m) => (
                  <Chip key={m}>{m}</Chip>
                ))}
              </span>
              <h3 className="mt-4 text-[16.5px] leading-tight font-semibold tracking-[-0.015em] text-balance">{t(`flows.${f.id}.title`)}</h3>
              <p className="mt-2 text-[14.5px] leading-relaxed text-fg-2">{t(`flows.${f.id}.card`)}</p>
              <span className="mt-auto inline-flex items-center gap-1.5 pt-5 text-[13px] font-medium text-fg-2 transition-colors group-hover:text-fg">
                {t("flows.home.open")}
                <ArrowRight size={13} className="text-muted transition-transform group-hover:translate-x-0.5" />
              </span>
            </a>
          ))}
          <a href={page} className="reveal group flex flex-col rounded-2xl bg-fg p-5 text-bg transition-opacity hover:opacity-90">
            <OwlMark size={24} inverse />
            <h3 className="mt-4 text-[16.5px] leading-tight font-semibold tracking-[-0.015em] text-balance">{t("flows.home.all")}</h3>
            <p className="mt-2 text-[14.5px] leading-relaxed opacity-75">{t("flows.home.allText")}</p>
            <span className="mt-auto inline-flex items-center gap-1.5 pt-5 text-[13px] font-medium">
              {t("flows.home.open")}
              <ArrowRight size={13} className="transition-transform group-hover:translate-x-0.5" />
            </span>
          </a>
        </div>
      </div>
    </section>
  );
}

/** The steps by the clock, in the look of the landing page's task: the person's rows stand out, the rest is the hub's. */
export function Timeline({ steps }: { steps: FlowStep[] }) {
  const { t } = useI18n();
  // A flow that runs over days has a day before the time, so its first column is wider.
  const days = steps.some((s) => s.day);
  return (
    <ol className="reveal rounded-2xl bg-canvas p-2 edge sm:p-3">
      {steps.map((s, i) => (
        <li
          key={i}
          className={`grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1.5 rounded-xl px-3 py-3.5 sm:gap-x-5 sm:px-4 ${days ? "sm:grid-cols-[4.75rem_minmax(0,1fr)]" : "sm:grid-cols-[2.75rem_minmax(0,1fr)]"} ${s.who === "person" ? "bg-surface shadow-[0_0_0_1px_var(--fg)]" : ""} ${i > 0 && s.who === "person" && steps[i - 1].who === "person" ? "mt-2" : ""} ${i > 0 && s.who !== "person" && steps[i - 1].who !== "person" ? "border-t border-hairline" : ""}`}
        >
          <div className="flex gap-1.5 font-mono text-[12.5px] leading-snug text-muted tabular-nums sm:row-span-2 sm:flex-col sm:gap-0.5 sm:self-start sm:pt-0.5">
            {s.day && <span>{t(s.day, s.dayParams)}</span>}
            {s.time && <time>{s.time}</time>}
          </div>
          <div>
            <Who who={s.who} />
          </div>
          <div className="col-span-2 min-w-0 sm:col-span-1 sm:col-start-2">
            <p className="text-[14.5px] leading-relaxed text-fg-2 text-pretty">
              <Rich text={t(s.text)} />
            </p>
            {(s.code || s.presses) && (
              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                {s.code?.map((c) => (
                  <span key={c} className="rounded-md bg-surface px-1.5 py-0.5 font-mono text-[11.5px] break-all text-fg-2 edge">
                    {c}
                  </span>
                ))}
                {s.presses?.map((p, n) => (
                  <span key={p} className={`inline-flex items-center rounded-lg px-3 py-1.5 text-[13px] font-medium ${n === s.presses!.length - 1 ? "bg-fg text-bg" : "bg-surface edge"}`}>
                    {t(p)}
                  </span>
                ))}
              </div>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}

export function Points({ title, items, check }: { title: string; items: MessageKey[]; check?: boolean }) {
  const { t } = useI18n();
  return (
    <section className="reveal rounded-2xl bg-surface p-5 edge">
      <h3 className="eyebrow">{title}</h3>
      <ul className="mt-3.5 flex flex-col gap-2.5">
        {items.map((k) => (
          <li key={k} className="flex gap-2.5 text-[14.5px] leading-relaxed text-fg-2">
            {check ? <Check size={15} className="mt-[0.3rem] shrink-0 text-fg" /> : <span className="mt-[0.6rem] size-1.5 shrink-0 rounded-full bg-fg" />}
            <span className="min-w-0 text-pretty">
              <Rich text={t(k)} />
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The same work by hand and with the hub: a table on a wide screen, one card per question on a phone. */
function Compare({ rows }: { rows: Flow["rows"] }) {
  const { t } = useI18n();
  return (
    <>
      <div className="reveal hidden overflow-hidden rounded-2xl bg-surface edge sm:block">
        <table className="w-full table-fixed border-collapse text-left">
          <thead>
            <tr>
              <th scope="col" className="w-[26%] px-5 py-3.5 text-[11.5px] font-medium tracking-[0.06em] text-muted uppercase">
                {t("flows.compare")}
              </th>
              <th scope="col" className="px-5 py-3.5 text-[14.5px] font-semibold text-muted">
                {t("flows.hand")}
              </th>
              <th scope="col" className="bg-surface-2 px-5 py-3.5 text-[14.5px] font-semibold">
                <span className="inline-flex items-center gap-2">
                  <OwlMark size={20} />
                  {t("flows.hub")}
                </span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([q, hand, hub]) => (
              <tr key={q} className="border-t border-hairline">
                <th scope="row" className="px-5 py-3.5 align-top text-[13.5px] font-medium text-muted">
                  {t(q)}
                </th>
                <td className="px-5 py-3.5 align-top text-[14.5px] leading-snug text-fg-2">
                  <Rich text={t(hand)} />
                </td>
                <td className="bg-surface-2 px-5 py-3.5 align-top text-[14.5px] leading-snug font-medium text-fg">
                  <Rich text={t(hub)} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-col gap-3 sm:hidden">
        {rows.map(([q, hand, hub]) => (
          <article key={q} className="reveal rounded-2xl bg-surface p-4 edge">
            <h4 className="eyebrow px-1">{t(q)}</h4>
            <dl className="mt-2.5 flex flex-col gap-1">
              <div className="flex items-baseline gap-4 rounded-lg px-3 py-2 text-[14.5px] leading-snug">
                <dt className="w-[30%] shrink-0 text-[13px] text-muted">{t("flows.hand")}</dt>
                <dd className="min-w-0 text-fg-2">
                  <Rich text={t(hand)} />
                </dd>
              </div>
              <div className="flex items-baseline gap-4 rounded-lg bg-surface-2 px-3 py-2 text-[14.5px] leading-snug font-medium">
                <dt className="w-[30%] shrink-0 text-[13px] font-normal text-muted">{t("flows.hub")}</dt>
                <dd className="min-w-0">
                  <Rich text={t(hub)} />
                </dd>
              </div>
            </dl>
          </article>
        ))}
      </div>
    </>
  );
}

/** A section of the docs, at its heading. A language that has no docs of its own reads the English pages. */
export function DocLink({ doc: d }: { doc: DocRef }) {
  const { lang, t } = useI18n();
  const anchor = lang === "ru" ? d.anchor.ru : d.anchor.en;
  return (
    <a href={`${data.base}${lang}/docs/${d.slug}/#${anchor}`} className="inline-flex items-center gap-1.5 rounded-lg bg-surface px-2.5 py-1.5 text-[13px] font-medium text-fg-2 edge transition-colors hover:bg-surface-2 hover:text-fg">
      {t(d.label)}
      <ArrowRight size={13} className="shrink-0 text-muted" />
    </a>
  );
}

/** Where the page lays the demo's window out in the flow itself; narrower, the flow plays full screen (as on the landing page). */
const WIDE = "(min-width: 1024px)";

/**
 * A flow in the live demo: a button until the reader asks, then the landing page's window with the flow's chapter in
 * it, right under what the person types. Nothing of the demo is loaded before the press.
 */
function FlowPlay({ chapter, note, open, onOpen, onClose }: { chapter: ChapterId; note?: MessageKey; open: boolean; onOpen: () => void; onClose: () => void }) {
  const { t } = useI18n();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) box.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [open]);
  if (!open)
    return (
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-1">
        <button type="button" data-flow-play={chapter} onClick={onOpen} className="candy inline-flex h-10 shrink-0 items-center gap-2 rounded-lg px-4 text-[14.5px] font-medium">
          <Play size={15} />
          {t("flows.play.watch")}
        </button>
        <p className="min-w-0 flex-1 basis-[16rem] text-[13.5px] leading-snug text-muted text-pretty">{t("flows.play.note")}</p>
      </div>
    );
  return (
    <div ref={box} data-flow-demo={chapter} className="scroll-mt-20">
      <DemoWindow chapter={chapter} className="h-[min(72svh,600px)] min-h-[440px]" />
      <div className="mt-3 flex items-start gap-4 px-1">
        <p className="min-w-0 flex-1 text-[14px] leading-relaxed text-fg-2 text-pretty">
          {t(`chapter.${chapter}.text`)}
          {note && <span className="text-muted"> {t(note)}</span>}
        </p>
        <button type="button" onClick={onClose} className="ghost inline-flex h-9 shrink-0 items-center gap-2 rounded-lg px-3 text-[13.5px] font-medium">
          <Close size={15} />
          {t("flows.play.close")}
        </button>
      </div>
    </div>
  );
}

function FlowPart({ flow, index, playing, onPlay }: { flow: Flow; index: number; playing: boolean; onPlay: (id: FlowId | null) => void }) {
  const { t } = useI18n();
  const k = (name: string) => `flows.${flow.id}.${name}` as MessageKey;
  const demo = FLOW_CHAPTERS[flow.id];
  return (
    <section id={flow.id} data-flow className="scroll-mt-14 border-t border-hairline py-14 sm:py-20">
      <div className="mx-auto grid max-w-[1320px] items-start gap-8 px-4 sm:px-6 lg:grid-cols-12 lg:gap-14 lg:px-10">
        <header className="lg:sticky lg:top-24 lg:col-span-4">
          <p className="eyebrow">
            <span className="font-mono tabular-nums">{num(index)}</span>
          </p>
          <h2 className="mt-3 text-[clamp(1.6rem,2.8vw,2.2rem)] leading-[1.08] font-semibold tracking-[-0.03em] text-balance">{t(k("title"))}</h2>
          <p className="mt-3.5 text-[16px] leading-relaxed text-fg-2 text-pretty">
            <Rich text={t(k("lead"))} />
          </p>
          <dl className="mt-7 flex flex-col gap-3">
            {flow.ledger.map(([a, label]) => (
              <div key={label} className="flex items-baseline gap-3">
                <dt className="order-2 text-[14.5px] leading-snug text-fg-2">{t(label)}</dt>
                <dd className="order-1 w-[5.75rem] shrink-0 font-mono text-[15px] font-medium whitespace-nowrap tabular-nums">{amount(t, a)}</dd>
              </div>
            ))}
          </dl>
        </header>
        <div className="flex min-w-0 flex-col gap-4 lg:col-span-8">
          <figure className="reveal rounded-2xl bg-surface p-5 shadow-[0_0_0_1px_var(--fg)]">
            <figcaption className="eyebrow">{t("flows.ask")}</figcaption>
            <blockquote className="mt-3 text-[15.5px] leading-relaxed whitespace-pre-line text-fg">{t(k("ask"))}</blockquote>
          </figure>
          {demo && <FlowPlay chapter={demo.chapter} note={demo.note} open={playing} onOpen={() => onPlay(flow.id)} onClose={() => onPlay(null)} />}
          <div>
            <p className="mb-2.5 flex items-baseline gap-2 px-1 text-[13px] text-muted">
              <span className="font-medium text-fg-2">{t("flows.clock")}</span>
              <span>·</span>
              <span>{t("flows.example")}</span>
            </p>
            <Timeline steps={flow.steps} />
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            <Points title={t("flows.stops")} items={flow.stops} />
            <Points title={t("flows.gets")} items={flow.gets} check />
          </div>
          <section className="reveal rounded-2xl bg-canvas p-5 edge">
            <h3 className="eyebrow">{t("flows.math")}</h3>
            <p className="mt-3 text-[15.5px] leading-relaxed text-fg text-pretty">
              <Rich text={t(k("math"))} />
            </p>
          </section>
          <Compare rows={flow.rows} />
          <p className="reveal px-1 text-[14.5px] leading-relaxed text-fg-2 text-pretty">
            <strong className="font-semibold text-fg">{t("flows.limit")}.</strong> <Rich text={t(k("limit"))} />
          </p>
          <div className="reveal flex flex-wrap items-center gap-2">
            <span className="mr-1 px-1 text-[13px] text-muted">{t("flows.docs")}</span>
            {flow.docs.map((id) => (
              <DocLink key={id} doc={DOCS[id]} />
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

/** The page: what it is and how to read its clock, the list of flows, each flow, then where to start. */
export function FlowsPage() {
  const { lang, t } = useI18n();
  // One demo on the page at a time: the flow that plays in its own part (a wide screen), or the one open full screen.
  const [playing, setPlaying] = useState<FlowId | null>(null);
  const [story, setStory] = useState<ChapterId | null>(null);
  const play = (id: FlowId | null) => {
    const chapter = id && FLOW_CHAPTERS[id]?.chapter;
    if (chapter && !window.matchMedia(WIDE).matches) return setStory(chapter);
    setPlaying(id);
  };
  return (
    <article>
      <header className="mx-auto max-w-[1320px] px-4 pt-10 pb-12 sm:px-6 sm:pt-14 sm:pb-16 lg:px-10">
        <p className="eyebrow">{t("flows.eyebrow")}</p>
        <h1 className="mt-3 max-w-[44rem] text-[clamp(1.9rem,3.8vw,2.75rem)] leading-[1.06] font-semibold tracking-[-0.035em] text-balance">{t("flows.title")}</h1>
        <p className="mt-4 max-w-[44rem] text-[17px] leading-relaxed text-fg-2 text-pretty">{t("flows.lead")}</p>
        <p className="mt-3 max-w-[44rem] text-[15px] leading-relaxed text-muted text-pretty">{t("flows.note")}</p>
        <nav aria-label={t("flows.index")} className="mt-9">
          <ol className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {FLOWS.map((f, i) => (
              <li key={f.id}>
                <a href={`#${f.id}`} className="flex h-full items-baseline gap-3 rounded-xl bg-surface px-4 py-3 edge transition-colors hover:bg-surface-2">
                  <span className="font-mono text-[12.5px] text-muted tabular-nums">{num(i)}</span>
                  <span className="text-[14.5px] leading-snug font-medium text-balance">{t(`flows.${f.id}.title`)}</span>
                </a>
              </li>
            ))}
          </ol>
        </nav>
      </header>
      {FLOWS.map((f, i) => (
        <FlowPart key={f.id} flow={f} index={i} playing={playing === f.id} onPlay={play} />
      ))}
      <footer className="border-t border-hairline bg-canvas py-14 sm:py-20">
        <div className="mx-auto flex max-w-[1320px] flex-col items-start gap-6 px-4 sm:px-6 md:flex-row md:items-center lg:px-10">
          <div className="max-w-[40rem]">
            <h2 className="text-[clamp(1.45rem,2.6vw,1.9rem)] leading-[1.12] font-semibold tracking-[-0.03em] text-balance">{t("flows.end.title")}</h2>
            <p className="mt-3 text-[16px] leading-relaxed text-fg-2 text-pretty">{t("flows.end.text")}</p>
          </div>
          <div className="flex flex-wrap gap-2 md:ml-auto">
            <a href={`${data.base}${lang}/#install`} className="candy inline-flex h-11 items-center gap-2 rounded-lg px-5 text-[15px] font-medium">
              {t("install.eyebrow")}
              <ArrowRight size={15} />
            </a>
            <a href={`${data.base}${lang}/docs/`} className="ghost inline-flex h-11 items-center rounded-lg px-5 text-[15px] font-medium">
              {t("nav.docs")}
            </a>
          </div>
        </div>
      </footer>
      {story && <Story start={story} chapters={FLOW_STORIES} onClose={() => setStory(null)} />}
    </article>
  );
}
