// Adding a step: one field where the person says what it should do ("Run the tests", "Review it with Codex",
// "Push, open a PR and merge"). Who does it is picked from the words (lib/step-words.ts) and shown before it is added;
// examples start it with a tap. Enter adds, Escape or a click elsewhere closes.

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CornerDownLeft } from "lucide-react";
import type { Project } from "@piomio/shared";
import type { WorkflowNode } from "@piomio/shared/workflows";
import { placeMenu, type MenuAnchor } from "../../../lib/menu";
import { stepFromWords } from "../../../lib/step-words";
import { KIND_ICON, stepBadge } from "./kinds";
import { t } from "../../../i18n";

export const STEP_EXAMPLES = ["tests", "review", "browser", "gate", "ship"] as const;

export interface StepPlace {
  /** The stage already has a step that changes the work: a writing step becomes a review. */
  writerBeside?: boolean;
  /** A ship may not go here (beside other steps, or a second one). */
  shipAllowed?: boolean;
}

export function StepComposer({ anchor, project, place, onAdd, onClose }: { anchor: MenuAnchor; project: Project; place: StepPlace; onAdd: (node: Omit<WorkflowNode, "id">) => void; onClose: () => void }) {
  const box = useRef<HTMLFormElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [words, setWords] = useState("");
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const examples = STEP_EXAMPLES.filter((x) => x !== "ship" || place.shipAllowed !== false);
  const guess = words.trim() ? stepFromWords(words, project, place) : undefined;
  const Icon = guess ? KIND_ICON[guess.kind] : undefined;

  useLayoutEffect(() => {
    const el = box.current;
    if (el) setPos(placeMenu(anchor, { width: el.offsetWidth, height: el.offsetHeight }, { width: window.innerWidth, height: window.innerHeight }));
  }, [anchor]);

  useEffect(() => {
    const outside = (e: Event) => {
      if (!box.current?.contains(e.target as Node)) closeRef.current();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeRef.current();
      }
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", key, true);
    window.addEventListener("resize", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", key, true);
      window.removeEventListener("resize", outside);
    };
  }, []);

  const add = (text: string) => text.trim() && onAdd(stepFromWords(text, project, place));

  return createPortal(
    <form
      ref={box}
      role="dialog"
      aria-label={t("workflow.builder.addTitle")}
      onSubmit={(e) => {
        e.preventDefault();
        add(words);
      }}
      className="animate-zoom fixed z-[1000] flex w-[min(340px,calc(100vw-16px))] flex-col gap-2 rounded-xl border border-hairline bg-surface p-2 shadow-pop"
      style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: -9999 }}
    >
      <div className="flex items-center gap-1.5 rounded-lg border border-border bg-surface px-2.5 focus-within:border-muted">
        <input
          autoFocus
          value={words}
          onChange={(e) => setWords(e.target.value)}
          placeholder={t("workflow.step.placeholder")}
          aria-label={t("workflow.step.placeholder")}
          className="h-9 min-w-0 flex-1 bg-transparent text-[13.5px] outline-none placeholder:text-muted/70"
        />
        <button type="submit" disabled={!words.trim()} aria-label={t("workflow.step.add")} title={t("workflow.step.add")} className="press flex size-6 items-center justify-center rounded-md text-muted hover:bg-surface-2 hover:text-fg disabled:opacity-30">
          <CornerDownLeft className="size-3.5" />
        </button>
      </div>
      {guess && Icon ? (
        <p className="flex items-center gap-1.5 px-1 pb-0.5 text-[12px] text-muted">
          <Icon className="size-3.5 shrink-0" />
          <span className="truncate">{t("workflow.step.will", { who: stepBadge({ id: "new", ...guess }, project) })}</span>
        </p>
      ) : (
        <div className="flex flex-col gap-1 px-0.5 pb-0.5">
          <span className="px-0.5 text-[11.5px] text-muted">{t("workflow.step.examples")}</span>
          <div className="flex flex-wrap gap-1">
            {examples.map((x) => (
              <button
                key={x}
                type="button"
                onClick={() => add(t(`workflow.step.example.${x}`))}
                className="press rounded-lg border border-dashed border-border px-2 py-1 text-left text-[12px] leading-snug text-muted hover:border-fg/30 hover:text-fg"
              >
                {t(`workflow.step.example.${x}`)}
              </button>
            ))}
          </div>
        </div>
      )}
    </form>,
    document.body,
  );
}
