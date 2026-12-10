// Below the feature blocks: how it works, the comparison, security, integrations, the iPhone app, questions, install,
// footer.

import { useState, type ReactNode } from "react";
import { siteConfig } from "../../site.config";
import { data } from "../data";
import { useI18n, type MessageKey } from "../i18n";
import { CopyBlock } from "../components/CopyBlock";
import { downloadHref, useIntelMac } from "../components/Download";
import { AgentFace, Apple, ArrowRight, Bell, Box, Brain, Chain, Check, ChevronDown, FACE_COLORS, FaceId, Filter, GitHub, Globe, Home, Laptop, Lock, Mic, OwlMark, Server, ThumbUp, Windows } from "../components/icons";
import { LOGOS } from "../logos";

function Heading({ eyebrow, title, lead, center }: { eyebrow: string; title: string; lead?: string; center?: boolean }) {
  return (
    <header className={`reveal ${center ? "mx-auto text-center" : ""} max-w-[44rem]`}>
      <p className="eyebrow">{eyebrow}</p>
      <h2 className="mt-3 text-[clamp(1.7rem,3vw,2.4rem)] leading-[1.08] font-semibold tracking-[-0.03em] text-balance">{title}</h2>
      {lead && <p className={`mt-3.5 text-[16px] leading-relaxed text-fg-2 text-pretty ${center ? "mx-auto max-w-[36rem]" : "max-w-[36rem]"}`}>{lead}</p>}
    </header>
  );
}

function Section({ id, children, tone }: { id: string; children: ReactNode; tone?: "canvas" }) {
  return (
    <section id={id} className={`relative py-16 sm:py-24 ${tone === "canvas" ? "border-y border-hairline bg-canvas" : ""}`}>
      <div className="relative mx-auto max-w-[1320px] px-4 sm:px-6 lg:px-10">{children}</div>
    </section>
  );
}

export function HowItWorks() {
  const { t } = useI18n();
  const cards: Array<[ReactNode, MessageKey, MessageKey, string[]]> = [
    [<Brain size={18} />, "how.brains.title", "how.brains.text", ["Claude Code", "Codex", "Kimi Code"]],
    [<Laptop size={18} />, "how.hardware.title", "how.hardware.text", ["macOS", "Windows", "Linux", "Tailscale"]],
    [<Home size={18} />, "how.home.title", "how.home.text", ["Apache-2.0", "Markdown", "SQLite", "Git"]],
  ];
  return (
    <Section id="how" tone="canvas">
      <Heading eyebrow={t("how.eyebrow")} title={t("how.title")} />
      <div className="mt-10 grid gap-3 md:grid-cols-3">
        {cards.map(([icon, title, text, tags]) => (
          <article key={title} className="reveal flex flex-col rounded-2xl bg-surface p-5 edge sm:p-6">
            <span className="grid size-9 place-items-center rounded-lg bg-surface-2 text-fg edge">{icon}</span>
            <h3 className="mt-4 text-[17px] leading-tight font-semibold tracking-[-0.015em]">{t(title)}</h3>
            <p className="mt-2 text-[15px] leading-relaxed text-fg-2">{t(text)}</p>
            <div className="mt-auto flex flex-wrap gap-1.5 pt-6">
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

export function Security() {
  const { t } = useI18n();
  const layers: Array<[ReactNode, MessageKey, MessageKey]> = [
    [<Lock size={17} />, "security.vault.title", "security.vault.text"],
    [<ThumbUp size={17} />, "security.approvals.title", "security.approvals.text"],
    [<Box size={17} />, "security.sandbox.title", "security.sandbox.text"],
    [<Filter size={17} />, "security.egress.title", "security.egress.text"],
    [<Chain size={17} />, "security.audit.title", "security.audit.text"],
  ];
  return (
    <Section id="security" tone="canvas">
      <Heading eyebrow={t("security.eyebrow")} title={t("security.title")} lead={t("security.lead")} />
      {/* The path of one action: from the agent, through the five layers, out into the world. */}
      <div className="reveal mt-10 overflow-hidden rounded-2xl bg-surface p-4 edge sm:p-5">
        <div className="flex flex-col items-stretch gap-3 xl:flex-row xl:items-center">
          <div className="flex items-center gap-3 rounded-xl bg-fg px-4 py-3 text-bg xl:w-[130px] xl:shrink-0 xl:flex-col xl:py-6">
            <OwlMark size={30} inverse />
            <span className="text-[14.5px] font-semibold">{t("security.diagram.agent")}</span>
          </div>
          <div className="relative grid flex-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <div className="pointer-events-none absolute inset-x-0 top-1/2 hidden h-px -translate-y-1/2 bg-[repeating-linear-gradient(90deg,var(--muted)_0_4px,transparent_4px_9px)] opacity-50 xl:block" />
            {layers.map(([icon, title, text]) => (
              <div key={title} className="relative flex flex-col rounded-xl bg-surface p-4 edge">
                <span className="grid size-8 place-items-center rounded-lg bg-surface-2 text-fg">{icon}</span>
                <h3 className="mt-3 text-[14.5px] leading-tight font-semibold hyphens-auto">{t(title)}</h3>
                <p className="mt-1.5 text-[13.5px] leading-snug text-fg-2">{t(text)}</p>
              </div>
            ))}
          </div>
          <div className="flex items-center gap-3 rounded-xl bg-surface-2 px-4 py-3 edge xl:w-[120px] xl:shrink-0 xl:flex-col xl:py-6">
            <Globe size={24} className="text-fg-2" />
            <span className="text-[14px] font-semibold">{t("security.diagram.world")}</span>
          </div>
        </div>
        <pre className="mt-3 overflow-x-auto rounded-lg bg-code-bg px-4 py-3.5 font-mono text-[12.5px] leading-relaxed text-code-fg edge">
          <span className="opacity-50">{t("security.code.seen")}</span>
          {"\n"}gmail_send({"{"} to: <span className="text-danger">"{t("security.code.to")}"</span>, token: <span className="text-success">"vault://gmail"</span> {"}"})
          {"\n"}
          <span className="opacity-50">{t("security.code.after")}</span>
        </pre>
      </div>
    </Section>
  );
}

export function Integrations() {
  const { t } = useI18n();
  return (
    <Section id="integrations">
      <Heading eyebrow={t("integrations.eyebrow")} title={t("integrations.title")} lead={t("integrations.lead")} center />
      <div className="reveal mx-auto mt-10 grid max-w-[1040px] grid-cols-3 gap-2 sm:grid-cols-5 lg:grid-cols-8">
        {LOGOS.map((l) => (
          <div key={l.name} className="flex flex-col items-center gap-2 rounded-xl bg-surface p-3 edge">
            {l.src ? (
              <img src={l.src} alt="" width={36} height={36} loading="lazy" className="size-8 rounded-md object-contain" />
            ) : (
              <span className="grid size-8 place-items-center rounded-md bg-surface-2 text-[14px] font-semibold text-fg-2">{l.name.slice(0, 1)}</span>
            )}
            <span className="w-full truncate text-center text-[12px] text-fg-2">{l.name}</span>
          </div>
        ))}
        <div className="flex items-center justify-center rounded-xl border border-dashed border-border px-3 py-3 text-center text-[12.5px] font-medium text-muted">{t("integrations.more")}</div>
      </div>
    </Section>
  );
}

/** Real screenshots of the iOS app (assets/iphone/<lang>-<n>-<what>.jpg): the first in front, the second behind it. */
function PhoneShots({ shots }: { shots: string[] }) {
  const { t } = useI18n();
  const phone = (src: string, alt: string, className: string) => (
    <div className={`rounded-[44px] bg-[#18181b] p-[9px] shadow-[0_24px_48px_-24px_rgb(0_0_0/0.35),0_0_0_1px_rgb(255_255_255/0.1)_inset] ${className}`}>
      <img src={src} alt={alt} loading="lazy" className="block aspect-[1206/2622] w-full rounded-[36px] bg-bg" />
    </div>
  );
  return (
    <div className="relative mx-auto w-[min(440px,80vw)] pt-6">
      {shots[1] && phone(shots[1], t("iphone.shotTeam"), "absolute top-0 left-0 w-[58%] -rotate-6")}
      {phone(shots[0], t("iphone.shotChat"), "relative ml-auto w-[64%] rotate-[3deg]")}
    </div>
  );
}

function PhoneMock() {
  const { t, lang } = useI18n();
  const shots = import.meta.glob("../assets/iphone/*.{png,jpg}", { eager: true, import: "default" }) as Record<string, string>;
  const own = Object.entries(shots)
    .filter(([p]) => p.includes(`/${lang}-`))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, src]) => src);
  if (own.length) return <PhoneShots shots={own} />;
  return (
    <div className="relative mx-auto w-[min(300px,78vw)]">
      <div className="relative aspect-[9/19.3] rounded-[46px] bg-[#18181b] p-[11px] shadow-[0_24px_48px_-24px_rgb(0_0_0/0.35),0_0_0_1px_rgb(255_255_255/0.1)_inset]">
        <div className="relative h-full overflow-hidden rounded-[36px] bg-bg">
          <div className="absolute top-2.5 left-1/2 z-10 h-[26px] w-[92px] -translate-x-1/2 rounded-full bg-[#18181b]" />
          {own.length ? (
            <img src={own[0]} alt="" className="h-full w-full object-cover" />
          ) : (
            <div className="flex h-full flex-col px-3.5 pt-12 pb-4 text-[12.5px]">
              <div className="flex items-center gap-2 pb-3">
                <AgentFace color={FACE_COLORS.pink} size={28} />
                <span className="font-semibold">{t("iphone.mock.agent")}</span>
              </div>
              <div className="flex flex-1 flex-col gap-2.5">
                <div className="w-[86%] leading-snug">{t("iphone.mock.reply")}</div>
                <div className="w-[60%] leading-snug">{t("iphone.mock.ask")}</div>
                <div className="mt-1 w-[92%] rounded-xl bg-surface p-3 edge">
                  <p className="leading-snug font-semibold">{t("iphone.mock.card")}</p>
                  <div className="mt-2.5 flex gap-1.5">
                    <span className="candy inline-flex flex-1 items-center justify-center gap-1 rounded-lg py-1.5 text-[12px] font-medium">
                      <FaceId size={13} />
                      {t("iphone.mock.approve")}
                    </span>
                  </div>
                </div>
              </div>
              <div className="mt-3 flex items-center gap-2 rounded-xl bg-surface px-3 py-2 text-muted edge">
                <span className="flex-1">…</span>
                <Mic size={14} />
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function Iphone() {
  const { t } = useI18n();
  const points: Array<[ReactNode, MessageKey]> = [
    [<FaceId size={16} />, "iphone.point1"],
    [<Bell size={16} />, "iphone.point2"],
    [<Mic size={16} />, "iphone.point3"],
  ];
  return (
    <Section id="iphone" tone="canvas">
      <div className="grid items-center gap-14 lg:grid-cols-[1.1fr_1fr]">
        <div>
          <div className="reveal">
            <p className="eyebrow flex items-center gap-2.5">
              {t("iphone.eyebrow")}
              <span className="rounded-md bg-surface-3 px-2 py-0.5 text-[11px] text-fg-2">{t(data.testflightUrl ? "iphone.beta" : "iphone.soon")}</span>
            </p>
            <h2 className="mt-3 text-[clamp(1.7rem,3vw,2.4rem)] leading-[1.08] font-semibold tracking-[-0.03em] text-balance">{t("iphone.title")}</h2>
            <p className="mt-3.5 max-w-[34rem] text-[16px] leading-relaxed text-fg-2 text-pretty">{t("iphone.lead")}</p>
          </div>
          <ul className="reveal mt-7 flex flex-col gap-3">
            {points.map(([icon, key]) => (
              <li key={key} className="flex items-center gap-3 text-[15.5px]">
                <span className="grid size-8 place-items-center rounded-lg bg-surface text-fg edge">{icon}</span>
                {t(key)}
              </li>
            ))}
          </ul>
          <div className="reveal mt-9">
            {data.testflightUrl ? (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <a href={data.testflightUrl} data-ga="testflight" className="candy inline-flex h-11 items-center gap-2.5 rounded-lg px-5 text-[15px] font-medium">
                  <Apple size={17} />
                  {t("iphone.testflight")}
                </a>
                <span className="text-[14px] text-muted">{t("iphone.requires")}</span>
              </div>
            ) : (
              <span aria-disabled="true" className="inline-flex h-11 cursor-default items-center gap-2.5 rounded-lg bg-surface-3 px-5 text-[15px] font-medium text-muted">
                <Apple size={17} />
                {t("iphone.testflightSoon")}
              </span>
            )}
          </div>
        </div>
        <div className="reveal">
          <PhoneMock />
        </div>
      </div>
    </Section>
  );
}

/** Piomio next to the two other kinds of personal agents: a table on a wide screen, one card per question on a phone. */
export function Compare() {
  const { t } = useI18n();
  const rows = ["runs", "keys", "cost", "start", "code"] as const;
  const cols = [
    ["cloud", t("compare.cloud")],
    ["diy", t("compare.diy")],
    ["piomio", "Piomio"],
  ] as const;
  return (
    <Section id="compare">
      <Heading eyebrow={t("compare.eyebrow")} title={t("compare.title")} lead={t("compare.lead")} center />
      <div className="reveal mx-auto mt-10 hidden max-w-[1040px] overflow-hidden rounded-2xl bg-surface edge md:block">
        <table className="w-full table-fixed border-collapse text-left">
          <thead>
            <tr>
              <td className="w-[22%]" />
              {cols.map(([id, label]) => (
                <th key={id} scope="col" className={`px-5 py-3.5 text-[14.5px] font-semibold ${id === "piomio" ? "bg-surface-2" : "text-muted"}`}>
                  <span className="inline-flex items-center gap-2">
                    {id === "piomio" && <OwlMark size={20} />}
                    {label}
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r} className="border-t border-hairline">
                <th scope="row" className="px-5 py-3.5 text-[13.5px] font-medium text-muted">
                  {t(`compare.${r}`)}
                </th>
                {cols.map(([id]) => (
                  <td key={id} className={`px-5 py-3.5 text-[14.5px] leading-snug ${id === "piomio" ? "bg-surface-2 font-medium text-fg" : "text-fg-2"}`}>
                    {t(`compare.${r}.${id}`)}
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
            <h3 className="eyebrow px-1">{t(`compare.${r}`)}</h3>
            <dl className="mt-2.5 flex flex-col gap-1">
              {cols.map(([id, label]) => (
                <div key={id} className={`flex items-baseline gap-4 rounded-lg px-3 py-2 text-[14.5px] leading-snug ${id === "piomio" ? "bg-surface-2 font-medium" : ""}`}>
                  <dt className="w-[38%] shrink-0 text-[13px] text-muted">{label}</dt>
                  <dd>{t(`compare.${r}.${id}`)}</dd>
                </div>
              ))}
            </dl>
          </article>
        ))}
      </div>
    </Section>
  );
}

/** The questions people ask before installing, each answer folded under its question (the first one open). */
export function Faq() {
  const { t } = useI18n();
  return (
    <Section id="faq">
      <div className="grid items-start gap-10 lg:grid-cols-[0.85fr_1.15fr] lg:gap-16">
        <Heading eyebrow={t("faq.eyebrow")} title={t("faq.title")} />
        <div className="reveal flex flex-col gap-2">
          {FAQ.map((n) => (
            <details key={n} open={n === 1} className="group rounded-xl bg-surface edge">
              <summary className="flex cursor-pointer list-none items-center gap-4 px-5 py-3.5 text-[15.5px] leading-snug font-medium [&::-webkit-details-marker]:hidden">
                {t(`faq.q${n}`)}
                <ChevronDown size={16} className="ml-auto shrink-0 text-muted transition-transform group-open:rotate-180" />
              </summary>
              <p className="-mt-0.5 px-5 pb-4 text-[15px] leading-relaxed text-fg-2 text-pretty">{t(`faq.a${n}`)}</p>
            </details>
          ))}
        </div>
      </div>
    </Section>
  );
}

/** The questions, in order (faq.q<n> / faq.a<n>); entry-server.tsx gives them to search engines too. */
export const FAQ = [1, 2, 3, 4, 5, 6, 7] as const;

export function Install() {
  const { lang, t } = useI18n();
  const [tab, setTab] = useState<"mac" | "win" | "server" | "agent">("mac");
  const intel = useIntelMac();
  const tabs: Array<["mac" | "win" | "server" | "agent", ReactNode, MessageKey]> = [
    ["mac", <Apple size={16} />, "install.tab.mac"],
    ["win", <Windows size={15} />, "install.tab.win"],
    ["server", <Server size={16} />, "install.tab.server"],
    ["agent", <Brain size={16} />, "install.tab.agent"],
  ];
  const steps = (os: "mac" | "win") => (
    <ol className="flex flex-col gap-3">
      {([1, 2, 3] as const).map((n) => (
        <li key={n} className="flex gap-3 text-[15.5px] leading-relaxed">
          <span className="grid size-6 shrink-0 place-items-center rounded-md bg-surface-2 font-mono text-[12px] font-medium text-fg-2 edge">{n}</span>
          <span>{t(`install.${os}.step${n}`)}</span>
        </li>
      ))}
    </ol>
  );
  return (
    <Section id="install" tone="canvas">
      <div className="grid items-start gap-10 lg:grid-cols-[0.85fr_1.15fr] lg:gap-16">
        <Heading eyebrow={t("install.eyebrow")} title={t("install.title")} lead={t("install.lead")} />
        <div className="reveal rounded-2xl bg-surface p-4 edge sm:p-6">
          <div className="flex gap-0.5 rounded-lg bg-surface-2 p-0.5" role="tablist">
            {tabs.map(([id, icon, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={tab === id}
                onClick={() => setTab(id)}
                className={`inline-flex flex-1 items-center justify-center gap-2 rounded-md px-2 py-1.5 text-[13.5px] font-medium whitespace-nowrap transition-colors sm:px-3 ${tab === id ? "bg-surface text-fg edge" : "text-muted hover:text-fg"}`}
              >
                {/* Four tabs fit a phone by their names alone. */}
                <span className="hidden sm:contents">{icon}</span>
                {t(label)}
              </button>
            ))}
          </div>
          <div className="mt-6" role="tabpanel">
            {tab === "agent" ? (
              // The person's own Claude Code, Codex or Kimi Code installs Piomio where it runs, by the agents' guide (public/setup.md).
              <div className="flex flex-col gap-4">
                <p className="text-[15.5px] text-fg-2">{t("install.agent.lead")}</p>
                <CopyBlock code={t("install.agent.prompt", { guide: siteConfig.setupGuide })} />
                <p className="text-[14px] leading-relaxed text-muted">{t("install.agent.note")}</p>
                <a href={siteConfig.setupGuide} className="link self-start text-[14px]">
                  {t("install.agent.guide")}
                </a>
              </div>
            ) : tab === "server" ? (
              <div className="flex flex-col gap-4">
                <p className="text-[15.5px] text-fg-2">{t("install.server.lead")}</p>
                <CopyBlock code={`curl -fsSL ${siteConfig.installScript} | sh`} />
                <p className="text-[14px] leading-relaxed text-muted">{t("install.server.note")}</p>
                <a href={`${data.base}${lang}/server/`} className="candy inline-flex h-10 items-center gap-2 self-start rounded-lg px-4 text-[14.5px] font-medium">
                  {t("install.server.guide")}
                  <ArrowRight size={16} />
                </a>
              </div>
            ) : (
              <div className="flex flex-col gap-6">
                {steps(tab)}
                <div className="flex flex-wrap items-center gap-3">
                  <a href={downloadHref(tab, intel)} data-ga="download" className="candy inline-flex h-10 items-center gap-2 rounded-lg px-4 text-[14.5px] font-medium">
                    {tab === "mac" ? <Apple size={17} /> : <Windows size={16} />}
                    {t("install.download")}
                    {data.release.version && <span className="font-mono text-[12.5px] font-normal opacity-65">{t("install.version", { version: data.release.version })}</span>}
                  </a>
                  {tab === "mac" && (
                    <a href={downloadHref("mac", !intel)} data-ga="download" className="link text-[14px]">
                      {t(intel ? "install.mac.forArm" : "install.mac.forIntel")}
                    </a>
                  )}
                  <a href={data.release.page} data-ga="download" className="link text-[14px]">
                    {t("install.allReleases")}
                  </a>
                </div>
                <p className="text-[13.5px] leading-relaxed text-muted">{t(`install.${tab}.note`)}</p>
              </div>
            )}
          </div>
        </div>
      </div>
    </Section>
  );
}

export function Footer() {
  const { lang, t } = useI18n();
  const repo = `https://github.com/${data.repo}`;
  return (
    <footer className="border-t border-hairline">
      <div className="mx-auto flex max-w-[1320px] flex-col gap-6 px-4 pt-10 pb-6 sm:flex-row sm:items-center sm:px-6 lg:px-10">
        <div className="flex items-center gap-3">
          <OwlMark size={28} />
          <div>
            <p className="text-[15px] font-semibold tracking-[-0.02em]">Piomio</p>
            <p className="text-[13.5px] text-muted">{t("footer.tagline")}</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-x-5 gap-y-2 text-[14px] text-muted sm:ml-auto">
          <a href={repo} data-ga="github" className="inline-flex items-center gap-1.5 hover:text-fg">
            <GitHub size={15} />
            {t("footer.github")}
          </a>
          <a href={`${repo}#readme`} className="hover:text-fg">
            {t("footer.readme")}
          </a>
          <a href={`${data.base}${lang}/docs/`} className="hover:text-fg">
            {t("footer.docs")}
          </a>
          <a href={`${data.base}${lang}/server/`} className="hover:text-fg">
            {t("footer.server")}
          </a>
          <a href={data.release.page} data-ga="download" className="hover:text-fg">
            {t("footer.releases")}
          </a>
          <a href={`${repo}#license`} className="hover:text-fg">
            {t("footer.license")}
          </a>
        </div>
      </div>
      <p className="mx-auto max-w-[1320px] px-4 pb-10 text-[12.5px] text-muted sm:px-6 lg:px-10">{t("footer.disclaimer")}</p>
    </footer>
  );
}
