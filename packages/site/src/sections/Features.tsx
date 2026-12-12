// What the hub holds for you: five mechanisms in one switcher, one on screen at a time, with words on one side and a
// fragment of what the app shows for it on the other. The app's own screens stay in the demo at the top: a block names
// its chapter there (a tap plays it in the live window) and its page in the docs.

import type { ReactNode } from "react";
import { useI18n, type MessageKey } from "../i18n";
import { Check } from "../components/icons";
import { SeeAlso, type DocSlug } from "../components/DemoChip";
import { BudgetDiagram, DecisionDiagram, PipelineDiagram, ProofDiagram, WaitingDiagram } from "../components/Diagrams";
import { Heading, Section } from "../components/Section";
import { useTabs } from "../components/Tabs";
import type { ChapterId } from "../demo/protocol";

const BLOCK_IDS = ["pipeline", "proof", "decisions", "budget", "waiting"] as const;
type BlockId = (typeof BLOCK_IDS)[number];

const BLOCKS: Record<BlockId, { demo: ChapterId[]; docs: DocSlug; diagram: () => ReactNode }> = {
  pipeline: { demo: ["project"], docs: "workflows", diagram: () => <PipelineDiagram sheet /> },
  proof: { demo: ["project"], docs: "workflows", diagram: () => <ProofDiagram sheet /> },
  decisions: { demo: ["project"], docs: "workflows", diagram: () => <DecisionDiagram sheet /> },
  budget: { demo: [], docs: "spend", diagram: () => <BudgetDiagram sheet /> },
  waiting: { demo: ["waiting"], docs: "tasks", diagram: () => <WaitingDiagram sheet /> },
};

function Block({ id }: { id: BlockId }) {
  const { t } = useI18n();
  const { demo, docs, diagram } = BLOCKS[id];
  const k = (s: string) => `feature.${id}.${s}` as MessageKey;
  return (
    <article className="grid items-start gap-7 lg:grid-cols-12 lg:gap-12">
      <div className="flex flex-col lg:col-span-5">
        <h3 className="text-[clamp(1.35rem,2.1vw,1.7rem)] leading-[1.12] font-semibold tracking-[-0.03em] text-balance">{t(k("title"))}</h3>
        <p className="mt-3 text-[15.5px] leading-relaxed text-fg-2 text-pretty">{t(k("text"))}</p>
        <ul className="mt-5 flex flex-col gap-2">
          {(["p1", "p2", "p3"] as const).map((p) => (
            <li key={p} className="flex items-start gap-2.5 text-[14.5px] leading-snug">
              <Check size={15} className="mt-0.5 shrink-0 text-muted" />
              {t(k(p))}
            </li>
          ))}
        </ul>
        <div className="mt-6">
          <SeeAlso demo={demo} docs={docs} />
        </div>
      </div>
      <div className="lg:col-span-7">
        <div className="mx-auto w-full max-w-[680px] lg:mr-0">{diagram()}</div>
      </div>
    </article>
  );
}

export function Features() {
  const { t } = useI18n();
  const tabs = useTabs("feature", BLOCK_IDS);
  return (
    <Section id="features" tone="canvas">
      <Heading eyebrow={t("features.eyebrow")} title={t("features.title")} lead={t("features.lead")} wide />
      <div {...tabs.list} aria-label={t("features.title")} className="no-scrollbar relative -mx-4 mt-7 flex gap-2 overflow-x-auto px-4 py-1 sm:-mx-6 sm:px-6 lg:mx-0 lg:mt-8 lg:overflow-visible lg:px-0">
        {BLOCK_IDS.map((id, i) => (
          <button
            key={id}
            {...tabs.tab(id)}
            className={`inline-flex shrink-0 items-baseline gap-2 rounded-lg px-3 py-1.5 text-[13.5px] font-medium whitespace-nowrap transition-colors duration-200 ${
              id === tabs.active ? "bg-fg text-bg" : "bg-surface text-fg-2 edge hover:text-fg"
            }`}
          >
            <span className="font-mono text-[11.5px] tabular-nums opacity-60">{i + 1}</span>
            {t(`feature.${id}.eyebrow`)}
          </button>
        ))}
      </div>
      <div className="panels mt-7 lg:mt-8">
        {BLOCK_IDS.map((id) => (
          <div key={id} {...tabs.panel(id)} data-feature={id}>
            <Block id={id} />
          </div>
        ))}
      </div>
    </Section>
  );
}
