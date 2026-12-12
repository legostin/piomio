// Where a block of the page shows itself: a chapter of the demo as a button (a tap plays it in the live window at the
// top), and the docs page that says the rest.

import { data } from "../data";
import { useI18n } from "../i18n";
import type { ChapterId } from "../demo/protocol";
import { watchInDemo } from "../demo/watch";
import { ArrowRight, Play } from "./icons";

/** The docs pages the landing page points at (slugs of docs/guide). */
export type DocSlug = "workflows" | "spend" | "tasks" | "machines" | "approvals" | "computer" | "chat";

export function DemoChip({ id }: { id: ChapterId }) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      onClick={() => watchInDemo(id)}
      className="inline-flex items-center gap-2 rounded-lg bg-surface px-2.5 py-1.5 text-[13px] font-medium edge transition-colors hover:bg-surface-2"
    >
      <Play size={11} className="text-muted" />
      {t(`chapter.${id}.chip`)}
    </button>
  );
}

export function DocsLink({ slug }: { slug: DocSlug }) {
  const { lang, t } = useI18n();
  return (
    <a href={`${data.base}${lang}/docs/${slug}/`} className="inline-flex items-center gap-1.5 rounded-lg px-1 py-1.5 text-[13px] font-medium text-fg-2 transition-colors hover:text-fg">
      {t(`see.${slug}`)}
      <ArrowRight size={13} className="text-muted" />
    </a>
  );
}

/** The line under a block: its chapters in the demo, then its page in the docs. */
export function SeeAlso({ demo = [], docs }: { demo?: readonly ChapterId[]; docs?: DocSlug }) {
  const { t } = useI18n();
  return (
    <div className="flex flex-wrap items-center gap-2">
      {demo.length > 0 && <span className="mr-1 text-[13px] text-muted">{t("features.inDemo")}</span>}
      {demo.map((c) => (
        <DemoChip key={c} id={c} />
      ))}
      {docs && <DocsLink slug={docs} />}
    </div>
  );
}
