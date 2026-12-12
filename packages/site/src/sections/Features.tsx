// What the hub holds for you: five mechanisms, each with words on one side and a fragment of what the app shows for it
// on the other, alternating sides as the page goes down. The app's own screens stay in the demo at the top: a block
// names its chapter there (a tap plays it in the live window) and its page in the docs.

import type { ReactNode } from "react";
import { useI18n, type MessageKey } from "../i18n";
import { Check } from "../components/icons";
import { SeeAlso, type DocSlug } from "../components/DemoChip";
import { BudgetDiagram, DecisionDiagram, PipelineDiagram, ProofDiagram, WaitingDiagram } from "../components/Diagrams";
import type { ChapterId } from "../demo/protocol";

type BlockId = "pipeline" | "proof" | "decisions" | "budget" | "waiting";

const BLOCKS: Array<{ id: BlockId; demo: ChapterId[]; docs: DocSlug; diagram: () => ReactNode }> = [
  { id: "pipeline", demo: ["project"], docs: "workflows", diagram: () => <PipelineDiagram /> },
  { id: "proof", demo: ["project"], docs: "workflows", diagram: () => <ProofDiagram /> },
  { id: "decisions", demo: ["project"], docs: "workflows", diagram: () => <DecisionDiagram /> },
  { id: "budget", demo: [], docs: "spend", diagram: () => <BudgetDiagram /> },
  { id: "waiting", demo: ["waiting"], docs: "tasks", diagram: () => <WaitingDiagram /> },
];

function Block({ id, demo, docs, diagram, flip }: (typeof BLOCKS)[number] & { flip: boolean }) {
  const { t } = useI18n();
  const k = (s: string) => `feature.${id}.${s}` as MessageKey;
  return (
    <article id={`feature-${id}`} className="grid items-center gap-8 lg:grid-cols-12 lg:gap-14">
      <div className={`reveal flex flex-col justify-center lg:col-span-5 ${flip ? "lg:order-2" : ""}`}>
        <p className="eyebrow">{t(k("eyebrow"))}</p>
        <h3 className="mt-3 text-[clamp(1.45rem,2.4vw,1.95rem)] leading-[1.1] font-semibold tracking-[-0.03em] text-balance">{t(k("title"))}</h3>
        <p className="mt-3.5 text-[16px] leading-relaxed text-fg-2 text-pretty">{t(k("text"))}</p>
        <ul className="mt-6 flex flex-col gap-2.5">
          {(["p1", "p2", "p3"] as const).map((p) => (
            <li key={p} className="flex items-start gap-2.5 text-[15px] leading-snug">
              <Check size={15} className="mt-0.5 shrink-0 text-muted" />
              {t(k(p))}
            </li>
          ))}
        </ul>
        <div className="mt-7">
          <SeeAlso demo={demo} docs={docs} />
        </div>
      </div>
      <div className={`lg:col-span-7 ${flip ? "lg:order-1" : ""}`}>
        <div className="reveal mx-auto w-full max-w-[680px]">{diagram()}</div>
      </div>
    </article>
  );
}

export function Features() {
  const { t } = useI18n();
  return (
    <section id="features" className="relative border-t border-hairline py-16 sm:py-24">
      <div className="mx-auto max-w-[1320px] px-4 sm:px-6 lg:px-10">
        <header className="reveal mx-auto max-w-[46rem] text-center">
          <p className="eyebrow">{t("features.eyebrow")}</p>
          <h2 className="mt-3 text-[clamp(1.7rem,3vw,2.4rem)] leading-[1.08] font-semibold tracking-[-0.03em] text-balance">{t("features.title")}</h2>
          <p className="mx-auto mt-3.5 max-w-[38rem] text-[16px] leading-relaxed text-fg-2 text-pretty">{t("features.lead")}</p>
        </header>
        <div className="mt-14 flex flex-col gap-20 sm:mt-16 lg:gap-28">
          {BLOCKS.map((b, i) => (
            <Block key={b.id} {...b} flip={i % 2 === 1} />
          ))}
        </div>
      </div>
    </section>
  );
}
