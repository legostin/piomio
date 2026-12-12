// The first screen: the headline, what Piomio is in a few sentences and the download over the live app in the middle of
// the screen, and the demo's chapters under it to pick from: the work an engineer hands off first, the day's chores
// after a divider (demo/order.ts). A chapter that ends hands over to the next one, like a showreel; the rest of the page
// can ask for a chapter too (demo/watch.ts), also for one that plays a worked example and has no chip in the row. On a
// phone the window lets touches through to the page (it scrolls freely) and a tap opens the chapters full screen as
// stories.

import { Fragment, useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n";
import { Play } from "../components/icons";
import { DownloadButton } from "../components/Download";
import { DemoWindow } from "../demo/DemoWindow";
import { Story } from "../demo/Story";
import { FLOW_STORIES, SHOWN, WORK } from "../demo/order";
import type { ChapterId } from "../demo/protocol";
import { WATCH_EVENT, type WatchRequest } from "../demo/watch";

const WIDE = "(min-width: 1024px)";
/** After a chapter ends, the next one starts this much later. */
const NEXT_MS = 2400;

/** Wide or not, once the page runs (null while prerendered: no live window starts before the layout is known). */
function useWide(): boolean | null {
  const [wide, setWide] = useState<boolean | null>(null);
  useEffect(() => {
    const m = window.matchMedia(WIDE);
    const on = () => setWide(m.matches);
    on();
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return wide;
}

function Picker({ active, onPick }: { active: ChapterId; onPick: (id: ChapterId) => void }) {
  const { t } = useI18n();
  const row = useRef<HTMLDivElement>(null);
  // Keep the chosen chapter in sight where the row scrolls (phones).
  useEffect(() => {
    const r = row.current;
    const el = r?.querySelector<HTMLElement>(`[data-chip="${active}"]`);
    if (el && r && r.scrollWidth > r.clientWidth) r.scrollTo({ left: el.offsetLeft - r.clientWidth / 2 + el.clientWidth / 2, behavior: "smooth" });
  }, [active]);
  return (
    <div
      ref={row}
      role="tablist"
      aria-label={t("demo.chapters")}
      className="no-scrollbar -mx-4 flex gap-2 overflow-x-auto px-4 py-1 sm:mx-0 sm:flex-wrap sm:justify-center sm:overflow-visible sm:px-0"
    >
      {SHOWN.map((id, n) => {
        const on = id === active;
        return (
          <Fragment key={id}>
            {/* Between the work and the chores: a hairline, not a label. */}
            {n === WORK.length && <span aria-hidden="true" className="mx-1 h-5 w-px shrink-0 self-center bg-border" />}
            <button
              type="button"
              role="tab"
              data-chip={id}
              aria-selected={on}
              onClick={() => onPick(id)}
              className={`shrink-0 rounded-lg px-3 py-1.5 text-[13.5px] font-medium whitespace-nowrap transition-colors duration-200 ${
                on ? "bg-fg text-bg" : "bg-surface text-fg-2 edge hover:text-fg"
              }`}
            >
              {t(`chapter.${id}.chip`)}
            </button>
          </Fragment>
        );
      })}
    </div>
  );
}

export function Stage() {
  const { t } = useI18n();
  const wide = useWide();
  const [chapter, setChapter] = useState<ChapterId>(SHOWN[0]);
  // Full screen (phones): the chapter it opens at, among the day's chapters or the flows' own.
  const [story, setStory] = useState<{ start: ChapterId; chapters: readonly ChapterId[] } | null>(null);
  const openStory = (id: ChapterId, flow = false) => setStory({ start: id, chapters: flow || !SHOWN.includes(id) ? FLOW_STORIES : SHOWN });
  const [ended, setEnded] = useState<{ id: ChapterId; at: number } | null>(null);
  const [run, setRun] = useState(0);
  const current = useRef(chapter);
  current.current = chapter;

  // A chapter asked for from below: on a wide screen the window plays it (again, if it is the one in it) and comes into
  // view; on a phone it opens full screen.
  useEffect(() => {
    const on = (e: Event) => {
      const { id, flow } = (e as CustomEvent<WatchRequest>).detail;
      if (!window.matchMedia(WIDE).matches) return openStory(id, flow);
      setEnded(null);
      if (current.current === id) setRun((r) => r + 1);
      else setChapter(id);
      document.getElementById("demo")?.scrollIntoView({ behavior: "smooth" });
    };
    window.addEventListener(WATCH_EVENT, on);
    return () => window.removeEventListener(WATCH_EVENT, on);
  }, []);

  // The showreel: when a chapter ends, the next one plays, unless the visitor picked another meanwhile. A flow's
  // chapter that is not in the row was asked for by itself and hands over to nothing.
  useEffect(() => {
    if (!ended) return;
    const n = SHOWN.indexOf(ended.id);
    if (n < 0 || n >= SHOWN.length - 1) return;
    const timer = setTimeout(() => setChapter((c) => (c === ended.id ? SHOWN[n + 1] : c)), NEXT_MS);
    return () => clearTimeout(timer);
  }, [ended]);

  return (
    <section id="demo" className="relative overflow-hidden">
      <div className="mx-auto max-w-[1320px] px-4 pt-8 pb-16 sm:px-6 sm:pt-10 lg:px-10 lg:pb-24">
        <header className="mx-auto flex max-w-[72rem] flex-col items-center text-center">
          <h1 className="text-[clamp(1.8rem,3.4vw,2.9rem)] leading-[1.06] font-semibold tracking-[-0.035em] text-balance">
            {/* The second half of the headline steps back to grey. */}
            {t("hero.titleLead")} <span className="block text-muted">{t("hero.titleMarker")}</span>
          </h1>
          <p className="mt-3 max-w-[52rem] text-[clamp(0.97rem,1.2vw,1.08rem)] leading-relaxed text-fg-2 text-pretty">{t("hero.lead")}</p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-x-3 gap-y-2">
            <DownloadButton />
            <a href="#install" className="ghost hidden h-11 items-center gap-2 rounded-lg px-5 text-[15px] font-medium sm:inline-flex">
              {t("hero.secondary")}
            </a>
          </div>
        </header>

        <div className="relative mx-auto mt-6 max-w-[1140px] sm:mt-7">
          <DemoWindow
            key={run}
            chapter={chapter}
            idle={wide === null || !!story}
            passive={wide === false}
            className="h-[min(66svh,560px)] min-h-[420px] lg:h-[clamp(460px,calc(100svh_-_400px),700px)]"
            onEnded={() => setEnded({ id: chapter, at: Date.now() })}
          />
          {wide === false && <button type="button" onClick={() => openStory(chapter)} aria-label={t("demo.tapToWatch")} className="absolute inset-x-0 top-10 bottom-0 rounded-b-2xl" />}
        </div>

        <div className="mx-auto mt-6 max-w-[1140px]">
          <Picker active={chapter} onPick={setChapter} />
          <div className="mx-auto mt-6 flex max-w-[44rem] flex-col items-center text-center" aria-live="polite">
            <h2 className="text-[clamp(1.2rem,2vw,1.55rem)] leading-tight font-semibold tracking-[-0.025em] text-balance">{t(`chapter.${chapter}.title`)}</h2>
            <p className="mt-2 text-[15.5px] leading-relaxed text-fg-2 text-pretty">{t(`chapter.${chapter}.text`)}</p>
            <button type="button" onClick={() => openStory(chapter)} className="candy mt-5 inline-flex h-10 items-center gap-2 rounded-lg px-4 text-[14.5px] font-medium lg:hidden">
              <Play size={15} />
              {t("demo.fullScreen")}
            </button>
          </div>
        </div>
      </div>
      {story && (
        <Story
          start={story.start}
          chapters={story.chapters}
          onClose={() => {
            setStory(null);
          }}
        />
      )}
    </section>
  );
}
