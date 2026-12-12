// Right under the first screen: the seven worked examples (src/flows.ts) to pick from, and the picked one in short:
// what it is, its numbers, how its clock starts. A flow the demo can play (demo/order.ts) plays in the live window of
// the first screen; the rest of every flow is its part of /<lang>/flows/. On a wide screen the flows are a column next
// to the picked one, each with its numbers in one line; on a phone, a row of short names above it.

import { data } from "../data";
import { useI18n, type MessageKey } from "../i18n";
import { ArrowRight, Play } from "../components/icons";
import { Heading, Section } from "../components/Section";
import { useTabs } from "../components/Tabs";
import { FLOW_CHAPTERS } from "../demo/order";
import { watchInDemo } from "../demo/watch";
import { FLOW_IDS, FLOWS, type Flow } from "../flows";
import { Chip, Timeline, amount } from "./Flows";

const num = (i: number) => String(i + 1).padStart(2, "0");

/** The picked flow: its marks, what it is, the ledger, where to see it played and in full, and how its clock starts. */
function FlowPanel({ flow, index }: { flow: Flow; index: number }) {
  const { lang, t } = useI18n();
  const k = (name: string) => `flows.${flow.id}.${name}` as MessageKey;
  const demo = FLOW_CHAPTERS[flow.id];
  return (
    <article className="rounded-2xl bg-surface p-5 edge sm:p-6">
      <p className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 font-mono text-[12.5px] text-muted tabular-nums">{num(index)}</span>
        {flow.marks.map((m) => (
          <Chip key={m}>{m}</Chip>
        ))}
      </p>
      <h3 className="mt-4 text-[clamp(1.25rem,2vw,1.5rem)] leading-tight font-semibold tracking-[-0.025em] text-balance">{t(k("title"))}</h3>
      <p className="mt-2 max-w-[46rem] text-[15.5px] leading-relaxed text-fg-2 text-pretty">{t(k("card"))}</p>
      <dl className="mt-5 grid gap-x-5 gap-y-2.5 sm:grid-cols-3">
        {flow.ledger.map(([a, label]) => (
          <div key={label} className="flex items-baseline gap-3 sm:flex-col sm:gap-1 sm:border-l sm:border-hairline sm:pl-4">
            <dt className="order-2 text-[13.5px] leading-snug text-fg-2">{t(label)}</dt>
            <dd className="order-1 w-[5.75rem] shrink-0 font-mono text-[15px] font-medium whitespace-nowrap tabular-nums sm:w-auto sm:text-[19px] sm:leading-tight">{amount(t, a)}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-5 flex flex-wrap items-center gap-x-3 gap-y-2.5">
        {demo && (
          <button type="button" data-flow-watch={demo.chapter} onClick={() => watchInDemo(demo.chapter, true)} className="candy inline-flex h-10 shrink-0 items-center gap-2 rounded-lg px-4 text-[14.5px] font-medium">
            <Play size={15} />
            {t("flows.play.watch")}
          </button>
        )}
        <a href={`${data.base}${lang}/flows/#${flow.id}`} data-flow-whole className="ghost inline-flex h-10 shrink-0 items-center gap-2 rounded-lg px-4 text-[14.5px] font-medium">
          {t("flows.home.whole")}
          <ArrowRight size={14} className="text-muted" />
        </a>
        {demo && (
          <p className="min-w-0 flex-1 basis-[15rem] text-[13px] leading-snug text-muted text-pretty">
            {t("flows.play.note")}
            {demo.note && <> {t(demo.note)}</>}
          </p>
        )}
      </div>
      <div className="mt-6">
        <p className="mb-2.5 flex items-baseline gap-2 px-1 text-[13px] text-muted">
          <span className="font-medium text-fg-2">{t("flows.clock")}</span>
          <span>·</span>
          <span>{t("flows.example")}</span>
        </p>
        {/* The whole clock is in the page; the panel shows how it starts and fades the rest out. */}
        <div className="fade-out-b max-h-[17.5rem] overflow-hidden p-px lg:max-h-[16.5rem]">
          <Timeline steps={flow.steps} />
        </div>
      </div>
    </article>
  );
}

export function FlowExplorer() {
  const { lang, t } = useI18n();
  const tabs = useTabs("flow", FLOW_IDS);
  return (
    <Section id="flows" tone="canvas">
      <Heading eyebrow={t("flows.eyebrow")} title={t("flows.home.title")} lead={t("flows.home.lead", { n: Object.keys(FLOW_CHAPTERS).length })} />
      <div className="mt-8 grid items-start gap-4 lg:mt-10 lg:grid-cols-12 lg:grid-rows-[auto_1fr] lg:gap-x-6 lg:gap-y-3">
        <div
          {...tabs.list}
          aria-label={t("flows.index")}
          className="no-scrollbar relative -mx-4 flex gap-2 overflow-x-auto px-4 py-1 sm:-mx-6 sm:px-6 lg:col-span-4 lg:col-start-1 lg:row-start-1 lg:mx-0 lg:flex-col lg:gap-1.5 lg:overflow-visible lg:p-0"
        >
          {FLOWS.map((f, i) => {
            const on = f.id === tabs.active;
            // The ledger's own numbers, so the line cannot drift from the flow.
            const [a, b, c] = f.ledger.map(([n]) => amount(t, n));
            return (
              <button
                key={f.id}
                {...tabs.tab(f.id)}
                className={`shrink-0 rounded-lg px-3 py-1.5 text-[13.5px] font-medium whitespace-nowrap transition-colors duration-200 lg:w-full lg:rounded-xl lg:px-4 lg:py-3 lg:text-left lg:font-normal lg:whitespace-normal ${
                  on ? "bg-fg text-bg lg:bg-surface lg:text-fg lg:shadow-[0_0_0_1px_var(--fg)]" : "text-fg-2 hover:text-fg max-lg:bg-surface max-lg:edge lg:hover:bg-surface lg:hover:edge"
                }`}
              >
                <span className="lg:hidden">{t(`flows.${f.id}.short`)}</span>
                <span className="hidden items-baseline gap-3 lg:flex">
                  <span className="font-mono text-[12.5px] text-muted tabular-nums">{num(i)}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[15px] leading-snug font-semibold tracking-[-0.01em] text-fg text-balance">{t(`flows.${f.id}.title`)}</span>
                    <span className="mt-1 block text-[13px] leading-snug text-fg-2">{t(`flows.${f.id}.gain`, { a, b, c })}</span>
                  </span>
                  {FLOW_CHAPTERS[f.id] && <Play size={11} className="shrink-0 self-center text-muted" aria-hidden="true" />}
                </span>
              </button>
            );
          })}
        </div>
        <div className="panels min-w-0 lg:col-span-8 lg:col-start-5 lg:row-span-2 lg:row-start-1">
          {FLOWS.map((f, i) => (
            <div key={f.id} {...tabs.panel(f.id)} data-flow-panel={f.id}>
              <FlowPanel flow={f} index={i} />
            </div>
          ))}
        </div>
        <a
          href={`${data.base}${lang}/flows/`}
          className="inline-flex items-center gap-1.5 justify-self-start rounded-lg px-1 py-1.5 text-[14px] font-medium text-fg-2 transition-colors hover:text-fg lg:col-span-4 lg:col-start-1 lg:row-start-2 lg:px-4"
        >
          {t("flows.home.all")}
          <ArrowRight size={14} className="text-muted" />
        </a>
      </div>
    </Section>
  );
}
