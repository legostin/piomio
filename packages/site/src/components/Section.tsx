// A section of the landing page and its heading: the small label, the title, a lead under it.

import type { ReactNode } from "react";

export function Heading({ eyebrow, title, lead, center }: { eyebrow: string; title: string; lead?: string; center?: boolean }) {
  return (
    <header className={`reveal ${center ? "mx-auto text-center" : ""} max-w-[44rem]`}>
      <p className="eyebrow">{eyebrow}</p>
      <h2 className="mt-3 text-[clamp(1.7rem,3vw,2.4rem)] leading-[1.08] font-semibold tracking-[-0.03em] text-balance">{title}</h2>
      {lead && <p className={`mt-3.5 text-[16px] leading-relaxed text-fg-2 text-pretty ${center ? "mx-auto max-w-[38rem]" : "max-w-[38rem]"}`}>{lead}</p>}
    </header>
  );
}

/** `tone="canvas"`: the grey band under every other section. */
export function Section({ id, children, tone }: { id: string; children: ReactNode; tone?: "canvas" }) {
  return (
    <section id={id} className={`relative py-16 sm:py-24 ${tone === "canvas" ? "border-y border-hairline bg-canvas" : ""}`}>
      <div className="relative mx-auto max-w-[1320px] px-4 sm:px-6 lg:px-10">{children}</div>
    </section>
  );
}
