// The pages for one kind of reader each (src/audiences.ts; /<lang>/for/<audience>/) and their three cards on the
// landing page. A page leads with the reader's situation, then goes block by block: a worked example by the clock, the
// mechanism, where the reader stays in control, what it does not do. Every block ends with the flows that show it step
// by step and the docs sections behind it.

import { siteConfig } from "../../site.config";
import { data } from "../data";
import { useI18n, type MessageKey } from "../i18n";
import { ArrowRight } from "../components/icons";
import { CopyBlock } from "../components/CopyBlock";
import { Figure } from "../components/AudienceFigures";
import { Rich } from "../components/Rich";
import { Heading } from "../components/Section";
import { AUDIENCES, audience, type AudienceId, type Block, type Part } from "../audiences";
import { Chip, DocLink, Points, Timeline, amount } from "./Flows";

const num = (i: number) => String(i + 1).padStart(2, "0");
const href = (lang: string, id: AudienceId) => `${data.base}${lang}/for/${id}/`;

/** On the landing page: who it is for, one card per reader. */
export function AudiencesTeaser() {
  const { lang, t } = useI18n();
  return (
    <section id="for" className="relative border-t border-hairline py-16 sm:py-24">
      <div className="relative mx-auto max-w-[1320px] px-4 sm:px-6 lg:px-10">
        <Heading eyebrow={t("for.eyebrow")} title={t("for.home.title")} lead={t("for.home.lead")} />
        <div className="mt-10 grid gap-3 md:grid-cols-3">
          {AUDIENCES.map((a) => (
            <a key={a.id} href={href(lang, a.id)} className="reveal group flex flex-col rounded-2xl bg-surface p-5 edge transition-colors hover:bg-surface-2">
              <span className="flex flex-wrap items-center gap-1.5">
                {a.marks.map((m) => (
                  <Chip key={m}>{m}</Chip>
                ))}
              </span>
              <h3 className="mt-4 text-[16.5px] leading-tight font-semibold tracking-[-0.015em] text-balance">{t(`for.${a.id}.name`)}</h3>
              <p className="mt-2 text-[14.5px] leading-relaxed text-fg-2 text-pretty">{t(`for.${a.id}.card`)}</p>
              <span className="mt-auto inline-flex items-center gap-1.5 pt-5 text-[13px] font-medium text-fg-2 transition-colors group-hover:text-fg">
                {t("for.home.open")}
                <ArrowRight size={13} className="text-muted transition-transform group-hover:translate-x-0.5" />
              </span>
            </a>
          ))}
        </div>
      </div>
    </section>
  );
}

/** A table: one row per question, one column per answer; on a phone, a card per row. `mark` is the column that stands out. */
function Table({ part }: { part: Extract<Part, { kind: "table" }> }) {
  const { t } = useI18n();
  return (
    <>
      <div className="reveal hidden overflow-hidden rounded-2xl bg-surface edge sm:block">
        <table className="w-full table-fixed border-collapse text-left">
          <thead>
            <tr>
              <th scope="col" className={`${part.cols.length > 2 ? "w-[22%]" : "w-[24%]"} px-5 py-3.5 text-[11.5px] font-medium tracking-[0.06em] text-muted uppercase`}>
                {t(part.corner)}
              </th>
              {part.cols.map((c, i) => (
                <th key={c} scope="col" className={`px-5 py-3.5 text-[14.5px] leading-snug font-semibold ${i === part.mark ? "bg-surface-2" : part.mark === undefined ? "" : "text-muted"}`}>
                  {t(c)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {part.rows.map((r) => (
              <tr key={r.head} className="border-t border-hairline">
                <th scope="row" className="px-5 py-3.5 align-top text-[13.5px] leading-snug font-medium text-muted">
                  {t(r.head)}
                </th>
                {r.cells.map((c, i) => (
                  <td key={c} className={`px-5 py-3.5 align-top text-[14.5px] leading-snug ${i === part.mark ? "bg-surface-2 font-medium text-fg" : "text-fg-2"}`}>
                    <Rich text={t(c)} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-col gap-3 sm:hidden">
        {part.rows.map((r) => (
          <article key={r.head} className="reveal rounded-2xl bg-surface p-4 edge">
            <h4 className="eyebrow px-1 text-balance">{t(r.head)}</h4>
            <dl className="mt-2.5 flex flex-col gap-1">
              {r.cells.map((c, i) => (
                <div key={c} className={`rounded-lg px-3 py-2 text-[14.5px] leading-snug ${i === part.mark ? "bg-surface-2 font-medium" : ""}`}>
                  <dt className="text-[12.5px] font-normal text-muted">{t(part.cols[i])}</dt>
                  <dd className={`mt-0.5 min-w-0 ${i === part.mark ? "" : "text-fg-2"}`}>
                    <Rich text={t(c)} />
                  </dd>
                </div>
              ))}
            </dl>
          </article>
        ))}
      </div>
    </>
  );
}

function PartView({ part }: { part: Part }) {
  const { t } = useI18n();
  switch (part.kind) {
    case "ask":
      return (
        <figure className="reveal rounded-2xl bg-surface p-5 shadow-[0_0_0_1px_var(--fg)]">
          <figcaption className="eyebrow">{t("flows.ask")}</figcaption>
          <blockquote className="mt-3 text-[15.5px] leading-relaxed whitespace-pre-line text-fg">{t(part.text)}</blockquote>
        </figure>
      );
    case "timeline":
      return (
        <div>
          <p className="mb-2.5 flex items-baseline gap-2 px-1 text-[13px] text-muted">
            <span className="font-medium text-fg-2">{t("flows.clock")}</span>
            <span>·</span>
            <span>{t("flows.example")}</span>
          </p>
          <Timeline steps={part.steps} />
        </div>
      );
    case "points":
      return (
        <div className={`grid gap-4 ${part.cards.length > 1 ? "md:grid-cols-2" : ""}`}>
          {part.cards.map((c) => (
            <Points key={c.title} title={t(c.title)} items={c.items} check={c.check} />
          ))}
        </div>
      );
    case "table":
      return <Table part={part} />;
    case "figure":
      return <Figure id={part.id} />;
    case "command":
      return (
        <div className="reveal">
          <CopyBlock code={`curl -fsSL ${siteConfig.installScript} | sh`} />
          <p className="mt-2.5 px-1 text-[14px] leading-relaxed text-fg-2 text-pretty">
            <Rich text={t(part.note)} />
          </p>
        </div>
      );
  }
}

function BlockPart({ id, block, index }: { id: AudienceId; block: Block; index: number }) {
  const { lang, t } = useI18n();
  const k = (name: string) => `for.${id}.${block.id}.${name}` as MessageKey;
  return (
    <section id={block.id} data-block className="scroll-mt-14 border-t border-hairline py-14 sm:py-20">
      <div className="mx-auto grid max-w-[1320px] items-start gap-8 px-4 sm:px-6 lg:grid-cols-12 lg:gap-14 lg:px-10">
        <header className="lg:sticky lg:top-24 lg:col-span-4">
          <p className="eyebrow">
            <span className="font-mono tabular-nums">{num(index)}</span>
          </p>
          <h2 className="mt-3 text-[clamp(1.6rem,2.8vw,2.2rem)] leading-[1.08] font-semibold tracking-[-0.03em] text-balance">{t(k("title"))}</h2>
          <p className="mt-3.5 text-[16px] leading-relaxed text-fg-2 text-pretty">
            <Rich text={t(k("lead"))} />
          </p>
        </header>
        <div className="flex min-w-0 flex-col gap-4 lg:col-span-8">
          {block.parts.map((p, i) => (
            <PartView key={i} part={p} />
          ))}
          {block.flows && (
            <div className="reveal flex flex-wrap items-center gap-2">
              <span className="mr-1 px-1 text-[13px] text-muted">{t("for.flows")}</span>
              {block.flows.map((f) => (
                <a
                  key={f}
                  href={`${data.base}${lang}/flows/#${f}`}
                  data-flow-link
                  className="inline-flex items-center gap-1.5 rounded-lg bg-canvas px-2.5 py-1.5 text-[13px] font-medium text-fg-2 edge transition-colors hover:bg-surface-2 hover:text-fg"
                >
                  {t(`flows.${f}.title`)}
                  <ArrowRight size={13} className="shrink-0 text-muted" />
                </a>
              ))}
            </div>
          )}
          <div className="reveal flex flex-wrap items-center gap-2">
            <span className="mr-1 px-1 text-[13px] text-muted">{t("flows.docs")}</span>
            {block.docs.map((d) => (
              <DocLink key={`${d.slug}#${d.anchor.en}`} doc={d} />
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

/** A page: the reader's situation and three numbers, the list of blocks, each block, the other readers, where to start. */
export function AudiencePage({ id }: { id: AudienceId }) {
  const { lang, t } = useI18n();
  const a = audience(id);
  const home = `${data.base}${lang}/`;
  return (
    <article>
      <header className="mx-auto max-w-[1320px] px-4 pt-10 pb-12 sm:px-6 sm:pt-14 sm:pb-16 lg:px-10">
        <p className="eyebrow">
          {t("for.eyebrow")} · {t(`for.${id}.name`)}
        </p>
        <h1 className="mt-3 max-w-[44rem] text-[clamp(1.9rem,3.8vw,2.75rem)] leading-[1.06] font-semibold tracking-[-0.035em] text-balance">{t(`for.${id}.title`)}</h1>
        <p className="mt-4 max-w-[44rem] text-[17px] leading-relaxed text-fg-2 text-pretty">{t(`for.${id}.lead`)}</p>
        <dl className="mt-7 flex max-w-[44rem] flex-col gap-3">
          {a.ledger.map(([n, label]) => (
            <div key={label} className="flex items-baseline gap-3">
              <dt className="order-2 text-[14.5px] leading-snug text-fg-2">{t(label)}</dt>
              <dd className="order-1 w-[4.25rem] shrink-0 font-mono text-[15px] font-medium whitespace-nowrap tabular-nums">{amount(t, n)}</dd>
            </div>
          ))}
        </dl>
        <div className="mt-8 flex flex-wrap gap-2">
          {a.guide && (
            <a href={`${home}server/`} className="candy inline-flex h-10 items-center gap-2 rounded-lg px-4 text-[14.5px] font-medium">
              {t("for.guide")}
              <ArrowRight size={14} />
            </a>
          )}
          <a href={`${home}#demo`} className={`${a.guide ? "ghost" : "candy"} inline-flex h-10 items-center gap-2 rounded-lg px-4 text-[14.5px] font-medium`}>
            {t("for.demo")}
            {!a.guide && <ArrowRight size={14} />}
          </a>
          <a href={`${home}#install`} className="ghost inline-flex h-10 items-center rounded-lg px-4 text-[14.5px] font-medium">
            {t("install.eyebrow")}
          </a>
        </div>
        <nav aria-label={t("for.index")} className="mt-9">
          <ol className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {a.blocks.map((b, i) => (
              <li key={b.id}>
                <a href={`#${b.id}`} className="flex h-full items-baseline gap-3 rounded-xl bg-surface px-4 py-3 edge transition-colors hover:bg-surface-2">
                  <span className="font-mono text-[12.5px] text-muted tabular-nums">{num(i)}</span>
                  <span className="text-[14.5px] leading-snug font-medium text-balance">{t(`for.${id}.${b.id}.title` as MessageKey)}</span>
                </a>
              </li>
            ))}
          </ol>
        </nav>
      </header>
      {a.blocks.map((b, i) => (
        <BlockPart key={b.id} id={id} block={b} index={i} />
      ))}
      <section className="border-t border-hairline py-14 sm:py-16">
        <div className="mx-auto max-w-[1320px] px-4 sm:px-6 lg:px-10">
          <p className="eyebrow">{t("for.others")}</p>
          <div className="mt-4 grid gap-3 md:grid-cols-2">
            {AUDIENCES.filter((o) => o.id !== id).map((o) => (
              <a key={o.id} href={href(lang, o.id)} data-audience-link className="reveal group flex flex-col rounded-2xl bg-surface p-5 edge transition-colors hover:bg-surface-2">
                <h3 className="flex items-center gap-2 text-[16.5px] leading-tight font-semibold tracking-[-0.015em]">
                  {t(`for.${o.id}.name`)}
                  <ArrowRight size={14} className="text-muted transition-transform group-hover:translate-x-0.5" />
                </h3>
                <p className="mt-2 text-[14.5px] leading-relaxed text-fg-2 text-pretty">{t(`for.${o.id}.card`)}</p>
              </a>
            ))}
          </div>
        </div>
      </section>
      <footer className="border-t border-hairline bg-canvas py-14 sm:py-20">
        <div className="mx-auto flex max-w-[1320px] flex-col items-start gap-6 px-4 sm:px-6 md:flex-row md:items-center lg:px-10">
          <div className="max-w-[40rem]">
            <h2 className="text-[clamp(1.45rem,2.6vw,1.9rem)] leading-[1.12] font-semibold tracking-[-0.03em] text-balance">{t(`for.${id}.end`)}</h2>
            <p className="mt-3 text-[16px] leading-relaxed text-fg-2 text-pretty">{t("flows.end.text")}</p>
          </div>
          <div className="flex flex-wrap gap-2 md:ml-auto">
            <a href={a.guide ? `${home}server/` : `${home}#install`} className="candy inline-flex h-11 items-center gap-2 rounded-lg px-5 text-[15px] font-medium">
              {t(a.guide ? "for.guide" : "install.eyebrow")}
              <ArrowRight size={15} />
            </a>
            <a href={`${home}flows/`} className="ghost inline-flex h-11 items-center rounded-lg px-5 text-[15px] font-medium">
              {t("nav.flows")}
            </a>
            <a href={`${home}docs/`} className="ghost inline-flex h-11 items-center rounded-lg px-5 text-[15px] font-medium">
              {t("nav.docs")}
            </a>
          </div>
        </div>
      </footer>
    </article>
  );
}
