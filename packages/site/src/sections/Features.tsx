// What sets Piomio apart: six blocks, words on one side and a diagram of how it works on the other, alternating sides
// as the page goes down; then the rest of the day as small tiles. The app's own screens stay in the demo at the top:
// every block names its chapters there, and a tap plays one in the live window.

import type { ReactNode } from "react";
import { useI18n, type MessageKey } from "../i18n";
import { Check, Layout, Play, Plug, Rss, Sun } from "../components/icons";
import { ApprovalDiagram, BrainsDiagram, PipelineDiagram, SkillDiagram, TeachFlow, TeamDiagram, WaitingDiagram } from "../components/Diagrams";
import type { ChapterId } from "../demo/protocol";
import { watchInDemo } from "../demo/watch";

type FeatureId = "teach" | "approvals" | "waiting" | "machines" | "team" | "pipeline";

/** A block's points: three, unless it says how many. */
const BLOCKS: Array<{ id: FeatureId; demo: ChapterId[]; diagram: () => ReactNode; featured?: boolean; points?: number }> = [
  { id: "teach", demo: ["browser"], diagram: () => <SkillDiagram />, featured: true },
  { id: "approvals", demo: ["send", "security"], diagram: () => <ApprovalDiagram /> },
  { id: "waiting", demo: ["waiting"], diagram: () => <WaitingDiagram /> },
  { id: "machines", demo: ["machines"], diagram: () => <BrainsDiagram /> },
  { id: "team", demo: ["team", "mail"], diagram: () => <TeamDiagram /> },
  { id: "pipeline", demo: ["project"], diagram: () => <PipelineDiagram />, points: 4 },
];

const TILES: Array<{ id: "morning" | "services" | "pages" | "channels"; icon: ReactNode }> = [
  { id: "morning", icon: <Sun size={18} /> },
  { id: "services", icon: <Plug size={18} /> },
  { id: "pages", icon: <Layout size={18} /> },
  { id: "channels", icon: <Rss size={18} /> },
];

/** A chapter of the demo as a button: its time and name; a tap plays it in the window at the top. */
function DemoChip({ id }: { id: ChapterId }) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      onClick={() => watchInDemo(id)}
      className="inline-flex items-center gap-2 rounded-lg bg-surface px-2.5 py-1.5 text-[13px] font-medium edge transition-colors hover:bg-surface-2"
    >
      <Play size={11} className="text-muted" />
      <span className="font-mono text-[11.5px] text-muted">{t(`chapter.${id}.time`)}</span>
      {t(`chapter.${id}.chip`)}
    </button>
  );
}

function Block({ id, demo, diagram, featured, points = 3, flip }: (typeof BLOCKS)[number] & { flip: boolean }) {
  const { t } = useI18n();
  const k = (s: string) => `feature.${id}.${s}` as MessageKey;
  const text = (
    <div className="reveal flex flex-col justify-center">
      <p className="eyebrow">{t(k("eyebrow"))}</p>
      <h3 className="mt-3 text-[clamp(1.45rem,2.4vw,1.95rem)] leading-[1.1] font-semibold tracking-[-0.03em] text-balance">{t(k("title"))}</h3>
      <p className="mt-3.5 text-[16px] leading-relaxed text-fg-2 text-pretty">{t(k("text"))}</p>
      {featured ? (
        <TeachFlow />
      ) : (
        <ul className="mt-6 flex flex-col gap-2.5">
          {Array.from({ length: points }, (_, i) => `p${i + 1}`).map((p) => (
            <li key={p} className="flex items-start gap-2.5 text-[15px] leading-snug">
              <Check size={15} className="mt-0.5 shrink-0 text-muted" />
              {t(k(p))}
            </li>
          ))}
        </ul>
      )}
      <div className="mt-7 flex flex-wrap items-center gap-2">
        <span className="mr-1 text-[13px] text-muted">{t("features.inDemo")}</span>
        {demo.map((c) => (
          <DemoChip key={c} id={c} />
        ))}
      </div>
    </div>
  );
  const media = <div className="reveal mx-auto w-full max-w-[680px]">{diagram()}</div>;
  return (
    <article
      id={`feature-${id}`}
      className={`grid items-center gap-8 lg:grid-cols-12 lg:gap-14 ${featured ? "rounded-2xl bg-canvas p-5 edge sm:p-8 lg:p-10" : ""}`}
    >
      <div className={`lg:col-span-5 ${flip ? "lg:order-2" : ""}`}>{text}</div>
      <div className={`lg:col-span-7 ${flip ? "lg:order-1" : ""}`}>{media}</div>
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
          <p className="mx-auto mt-3.5 max-w-[36rem] text-[16px] leading-relaxed text-fg-2 text-pretty">{t("features.lead")}</p>
        </header>
        <div className="mt-14 flex flex-col gap-20 sm:mt-16 lg:gap-28">
          {BLOCKS.map((b, i) => (
            <Block key={b.id} {...b} flip={i % 2 === 1} />
          ))}
        </div>
        <div className="mt-20 lg:mt-28">
          <h3 className="reveal text-center text-[clamp(1.25rem,2vw,1.55rem)] leading-tight font-semibold tracking-[-0.025em]">{t("features.moreTitle")}</h3>
          <div className="mt-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {TILES.map(({ id, icon }) => (
              <article key={id} className="reveal flex flex-col rounded-2xl bg-surface p-5 edge">
                <span className="grid size-9 place-items-center rounded-lg bg-surface-2 text-fg edge">{icon}</span>
                <h4 className="mt-4 text-[16.5px] leading-tight font-semibold tracking-[-0.015em] text-balance">{t(`feature.${id}.title`)}</h4>
                <p className="mt-2 text-[15px] leading-relaxed text-fg-2">{t(`feature.${id}.text`)}</p>
                <div className="mt-auto pt-5">
                  <DemoChip id={id} />
                </div>
              </article>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
