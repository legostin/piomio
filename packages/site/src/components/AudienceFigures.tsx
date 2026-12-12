// Small diagrams for the audience pages (src/audiences.ts), in the look of the landing page's own (Diagrams.tsx): three
// tasks side by side, the line a project's page shows about its work, what is in your hub and what the team sees, the
// ship node's switches, the three ways to use a server, the ports of a server install. Words come from the locales;
// commands, branches, ports and addresses read the same in every language.

import type { ReactNode } from "react";
import { useI18n, type MessageKey } from "../i18n";
import type { FigureId } from "../audiences";
import { BudgetDiagram, Code, Down, Frame, Label, Node, ProofDiagram } from "./Diagrams";
import { ArrowRight, Check, Globe, Laptop, Lock, Server } from "./icons";

/** Three tasks of three projects: two at work on one brain, the third in line (tasks.md "Limits"). */
function LanesFigure() {
  const { t } = useI18n();
  const lanes: Array<{ repo: string; branch: string; state: MessageKey; who: MessageKey; live: boolean }> = [
    { repo: "site/", branch: "piomio/footer-links", state: "diagram.pipeline.s1", who: "diagram.pipeline.s1who", live: true },
    { repo: "api/", branch: "piomio/login-rate-limit", state: "diagram.pipeline.s1", who: "diagram.pipeline.s1who", live: true },
    { repo: "cli/", branch: "piomio/help-config-path", state: "for.fig.lanes.queued", who: "for.fig.lanes.queuedWhy", live: false },
  ];
  return (
    <Frame>
      <Label>{t("for.fig.lanes.title")}</Label>
      <ul className="mt-3 flex flex-col gap-1.5">
        {lanes.map((l) => (
          <li key={l.repo} className={`flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl px-3.5 py-3 ${l.live ? "bg-surface shadow-[0_0_0_1px_var(--fg)]" : "bg-surface-2 text-muted edge"}`}>
            <span className="flex min-w-0 flex-wrap items-center gap-1.5">
              <Code className="font-medium text-fg">{l.repo}</Code>
              <Code>{l.branch}</Code>
            </span>
            <span className="flex min-w-0 items-center gap-2 sm:ml-auto">
              {l.live && <span className="live-dot size-1.5 shrink-0 rounded-full" />}
              <span className="text-[14px] font-semibold">{t(l.state)}</span>
              <span className="min-w-0 text-[13px] text-fg-2">{t(l.who)}</span>
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-3.5 px-1 text-[13px] leading-snug text-fg-2">{t("for.fig.lanes.note")}</p>
    </Frame>
  );
}

/** The one quiet line under a project's tasks (projects.md "How the work went": the docs' own example). */
function StatsFigure() {
  const { t } = useI18n();
  return (
    <Frame>
      <div className="rounded-xl bg-surface p-4 edge sm:p-5">
        <Label>{t("for.fig.stats.label")}</Label>
        <p className="mt-3 font-mono text-[12.5px] leading-relaxed text-fg [overflow-wrap:anywhere]">{t("for.fig.stats.line")}</p>
        <p className="mt-3.5 border-t border-hairline pt-3.5 text-[13px] leading-snug text-fg-2">{t("for.fig.stats.note")}</p>
      </div>
    </Frame>
  );
}

const Row = ({ children, mark }: { children: ReactNode; mark?: boolean }) => (
  <li className="flex items-start gap-2.5 text-[14px] leading-snug">
    {mark ? <Check size={14} className="mt-[0.2rem] shrink-0 text-fg" /> : <Lock size={13} className="mt-[0.22rem] shrink-0 text-muted" />}
    <span className="min-w-0">{children}</span>
  </li>
);

/** One person's hub and the team's code host: what stays on your computers, what crosses, what colleagues see. */
function BoundaryFigure() {
  const { t } = useI18n();
  return (
    <Frame>
      <div className="grid items-stretch gap-3 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
        <div className="rounded-xl bg-surface p-4 edge">
          <Label>{t("for.fig.boundary.mine")}</Label>
          <ul className="mt-3 flex flex-col gap-2.5 text-fg-2">
            <Row>{t("for.fig.boundary.m1")}</Row>
            <Row>{t("for.fig.boundary.m2")}</Row>
            <Row>{t("for.fig.boundary.m3")}</Row>
          </ul>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-1.5 md:flex-col" aria-hidden="true">
          <Code>git push</Code>
          <ArrowRight size={15} className="rotate-90 text-muted md:rotate-0" />
          <Code>gh pr create</Code>
        </div>
        <div className="rounded-xl bg-surface p-4 shadow-[0_0_0_1px_var(--fg)]">
          <Label>{t("for.fig.boundary.theirs")}</Label>
          <ul className="mt-3 flex flex-col gap-2.5">
            <Row mark>
              {t("for.fig.boundary.t1")} <Code>piomio/invoice-pdf</Code>
            </Row>
            <Row mark>{t("for.fig.boundary.t2")}</Row>
            <Row mark>{t("for.fig.boundary.t3")}</Row>
          </ul>
        </div>
      </div>
    </Frame>
  );
}

/** A switch as the workflow builder draws it, as a picture. */
const Switch = ({ on }: { on: boolean }) => (
  <span className={`relative inline-block h-[18px] w-8 shrink-0 rounded-full ${on ? "bg-fg" : "bg-surface-3 edge"}`} aria-hidden="true">
    <span className={`absolute top-[2px] size-[14px] rounded-full ${on ? "right-[2px] bg-bg" : "left-[2px] bg-surface edge"}`} />
  </span>
);

/** The ship node with its merge switch off (the builder's three switches; shared/src/workflows.ts ShipOptions). */
function ShipFigure() {
  const { t } = useI18n();
  const rows: Array<[MessageKey, boolean]> = [
    ["for.fig.ship.pr", true],
    ["for.fig.ship.ci", true],
    ["for.fig.ship.merge", false],
  ];
  return (
    <Frame>
      <div className="rounded-xl bg-surface p-4 edge sm:p-5">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <p className="text-[16px] leading-tight font-semibold tracking-[-0.015em]">{t("diagram.pipeline.s5")}</p>
          <span className="font-mono text-[11.5px] text-muted">PR, CI</span>
        </div>
        <ul className="mt-4 flex flex-col gap-3">
          {rows.map(([label, on]) => (
            <li key={label} className={`flex items-center gap-3 text-[14.5px] leading-snug ${on ? "font-medium" : "text-fg-2"}`}>
              <Switch on={on} />
              {t(label)}
              <span className="sr-only">{t(on ? "for.fig.ship.on" : "for.fig.ship.off")}</span>
            </li>
          ))}
        </ul>
        <p className="mt-4 border-t border-hairline pt-3.5 text-[13px] leading-snug text-fg-2">{t("for.fig.ship.note")}</p>
      </div>
    </Frame>
  );
}

/** The three ways to use a server: the hub there, the server as a computer of your hub, a replica of your hub. */
function ShapesFigure() {
  const { t } = useI18n();
  const shapes: Array<{ title: MessageKey; top: [ReactNode, string, MessageKey]; bottom: [ReactNode, string, MessageKey] }> = [
    {
      title: "for.self-hosted.shapes.a",
      top: [<Server size={16} />, t("task.hub"), "for.fig.shapes.a1"],
      bottom: [<Globe size={16} />, t("for.fig.shapes.you"), "for.fig.shapes.a2"],
    },
    {
      title: "for.self-hosted.shapes.b",
      top: [<Laptop size={16} />, t("task.hub"), "for.fig.shapes.b1"],
      bottom: [<Server size={16} />, "piomio-node", "for.fig.shapes.b2"],
    },
    {
      title: "for.self-hosted.shapes.c",
      top: [<Laptop size={16} />, t("task.hub"), "for.fig.shapes.c1"],
      bottom: [<Server size={16} />, t("task.hub"), "for.fig.shapes.c2"],
    },
  ];
  return (
    <Frame>
      <div className="grid gap-5 md:grid-cols-3 md:gap-3">
        {shapes.map((s) => (
          <div key={s.title} className="flex flex-col">
            <Label>{t(s.title)}</Label>
            <div className="mt-2.5">
              <Node icon={s.top[0]} title={s.top[1]} sub={t(s.top[2])} tone="live" />
              <Down />
              <Node icon={s.bottom[0]} title={s.bottom[1]} sub={t(s.bottom[2])} />
            </div>
          </div>
        ))}
      </div>
    </Frame>
  );
}

/** What a server install listens on (server.md "Ports") and what the link from anywhere reaches. */
function PortsFigure() {
  const { t } = useI18n();
  const ports: Array<{ port: string; what: MessageKey; on: string; closed?: boolean }> = [
    { port: "8080", what: "for.fig.ports.p8080", on: "127.0.0.1" },
    { port: "8081", what: "for.fig.ports.p8081", on: "127.0.0.1", closed: true },
    { port: "8082", what: "for.fig.ports.p8082", on: t("for.fig.ports.all") },
    { port: "8089", what: "for.fig.ports.p8089", on: "127.0.0.1", closed: true },
  ];
  return (
    <Frame>
      <div className="flex items-center gap-3 rounded-xl bg-surface px-3.5 py-3 shadow-[0_0_0_1px_var(--fg)]">
        <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-surface-2 text-fg-2 edge">
          <Globe size={16} />
        </span>
        <div className="min-w-0">
          <p className="font-mono text-[12.5px] leading-snug font-medium [overflow-wrap:anywhere]">{t("for.ph.link")}</p>
          <p className="mt-0.5 text-[13px] leading-snug text-fg-2">{t("for.fig.ports.link")}</p>
        </div>
      </div>
      <Down />
      <div className="rounded-xl bg-surface p-4 edge">
        <Label>{t("for.fig.ports.title")}</Label>
        <ul className="mt-3 flex flex-col gap-2.5">
          {ports.map((p) => (
            <li key={p.port} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-[14px] leading-snug">
              <span className="w-10 shrink-0 font-mono text-[13px] font-medium tabular-nums">{p.port}</span>
              <span className="min-w-0 flex-1 basis-[11rem] text-fg-2">{t(p.what)}</span>
              <span className="inline-flex shrink-0 items-center gap-1.5">
                {p.closed && <Lock size={12} className="self-center text-muted" />}
                <Code>{p.on}</Code>
              </span>
            </li>
          ))}
        </ul>
      </div>
    </Frame>
  );
}

const FIGURES: Record<FigureId, () => ReactNode> = {
  lanes: LanesFigure,
  budget: BudgetDiagram,
  stats: StatsFigure,
  boundary: BoundaryFigure,
  proof: ProofDiagram,
  ship: ShipFigure,
  shapes: ShapesFigure,
  ports: PortsFigure,
};

export function Figure({ id }: { id: FigureId }) {
  const Drawn = FIGURES[id];
  return (
    <div className="reveal">
      <Drawn />
    </div>
  );
}
