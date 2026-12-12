// How freely an agent works on its own and what it may spend: the mode, today's spend against today's budget, and the
// limits (any amount a day, goals at once, a little more for today). In the "Now" pane and on the agent's Access tab.

import { useState, type KeyboardEvent } from "react";
import type { AutonomyMode, GoalsView } from "@piomio/shared";
import { MAX_PARALLEL_GOALS } from "@piomio/shared/goals";
import { errorText } from "../lib/api";
import { formatUsd } from "../lib/spend";
import { parseUsd, todayStep } from "../lib/budget";
import { toast } from "../state/toast";
import { addToday, setAutonomy } from "../state/goals";
import { Button, cx, Segmented } from "./ui";
import { t } from "../i18n";

const MODES: AutonomyMode[] = ["off", "goals", "full"];
/** The budgets one tap away; any other is typed. */
export const DAILY_PRESETS = [10, 25, 50, 100];

const act = (fn: () => Promise<unknown>) => void fn().catch((e) => toast(errorText(e), "error"));

/** An amount typed in place: saved on Enter or when the field is left, cleared after. */
function AmountField({ label, onSave }: { label: string; onSave: (usd: number) => void }) {
  const [text, setText] = useState("");
  const bad = text.trim() !== "" && parseUsd(text) === undefined;
  const save = () => {
    const usd = parseUsd(text);
    if (usd === undefined) return;
    onSave(usd);
    setText("");
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      save();
    } else if (e.key === "Escape" && text) {
      e.stopPropagation();
      setText("");
    }
  };
  return (
    <label className={cx("flex h-7 w-[84px] items-center gap-0.5 rounded-md bg-surface-2 px-2 focus-within:ring-1 focus-within:ring-fg/30", bad && "ring-1 ring-warning")}>
      <span className="text-muted">$</span>
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKey}
        onBlur={save}
        inputMode="decimal"
        aria-label={label}
        aria-invalid={bad || undefined}
        placeholder={t("goals.ownAmount")}
        className="w-full min-w-0 bg-transparent font-medium tabular-nums outline-none placeholder:font-normal placeholder:text-muted/70"
      />
    </label>
  );
}

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: string }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} className={cx("press h-7 min-w-7 rounded-md px-2.5 font-medium tabular-nums", on ? "candy" : "bg-surface-2 text-muted hover:text-fg")}>
      {children}
    </button>
  );
}

/** The limits: the budget a day (a preset or any amount), how many goals at once, and a little more for today. */
export function AutonomyLimits({ view }: { view: GoalsView }) {
  const a = view.autonomy;
  const set = (patch: Parameters<typeof setAutonomy>[1]) => act(() => setAutonomy(view.agentId, patch));
  const own = !DAILY_PRESETS.includes(a.dailyUsd);
  const step = todayStep(a.dailyUsd);
  return (
    <div className="flex flex-col gap-2 text-[12px]">
      <div className="flex items-start gap-2">
        <span className="w-24 shrink-0 pt-1.5 text-muted">{t("goals.perDay")}</span>
        <div className="flex flex-wrap gap-1">
          {DAILY_PRESETS.map((usd) => (
            <Chip key={usd} on={a.dailyUsd === usd} onClick={() => set({ dailyUsd: usd })}>
              {`$${usd}`}
            </Chip>
          ))}
          {own && <span className="candy flex h-7 items-center rounded-md px-2.5 font-medium tabular-nums">{formatUsd(a.dailyUsd)}</span>}
          <AmountField label={t("goals.ownAmountLabel")} onSave={(usd) => set({ dailyUsd: usd })} />
        </div>
      </div>
      <div className="flex items-center gap-2">
        <span className="w-24 shrink-0 text-muted">{t("goals.atOnce")}</span>
        <div className="flex gap-1">
          {Array.from({ length: MAX_PARALLEL_GOALS }, (_, i) => i + 1).map((n) => (
            <Chip key={n} on={a.parallel === n} onClick={() => set({ parallel: n })}>
              {String(n)}
            </Chip>
          ))}
        </div>
      </div>
      {a.mode !== "off" && (
        <div className="flex items-center gap-2">
          <span className="w-24 shrink-0 text-muted">{t("goals.today")}</span>
          <div className="flex flex-wrap items-center gap-2">
            {view.today.extra ? <span className="tabular-nums text-muted">{t("goals.addedToday", { usd: formatUsd(view.today.extra) })}</span> : null}
            <button type="button" onClick={() => act(() => addToday(view.agentId, step))} className="press h-7 rounded-md bg-surface-2 px-2.5 font-medium text-muted tabular-nums hover:text-fg">
              {t("goals.addToday", { usd: formatUsd(step) })}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** How freely it works and what today cost. Full autonomy asks once, in place. `limitsOpen`: the limits are shown at once. */
export function AutonomyControls({ view, limitsOpen = false, card = true }: { view: GoalsView; limitsOpen?: boolean; card?: boolean }) {
  const [confirm, setConfirm] = useState(false);
  const [limits, setLimits] = useState(limitsOpen);
  const a = view.autonomy;
  const spent = view.today.usd;
  const cap = view.today.cap ?? a.dailyUsd;
  const share = cap > 0 ? Math.min(1, spent / cap) : 0;
  const over = spent >= cap && a.mode !== "off";
  const set = (patch: Parameters<typeof setAutonomy>[1]) => act(() => setAutonomy(view.agentId, patch));
  const held = view.goals.some((g) => g.held === "budget");
  const step = todayStep(a.dailyUsd);
  return (
    <div className={cx("flex flex-col gap-2.5", card && "rounded-xl border border-hairline bg-surface p-3 shadow-card")}>
      <Segmented<AutonomyMode>
        compact
        className="w-full [&>button]:flex-1"
        value={a.mode}
        onChange={(m) => {
          setConfirm(false);
          if (m === "full") setConfirm(true);
          else set({ mode: m });
        }}
        options={MODES.map((m) => ({ value: m, label: t(`goals.mode.${m}`), dot: m === a.mode && m !== "off" && view.now.length > 0 }))}
      />
      {confirm ? (
        <div className="animate-in flex flex-col gap-2 text-[12.5px] leading-snug">
          <p className="text-fg">{t("goals.fullConfirm", { usd: formatUsd(a.dailyUsd) })}</p>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="primary"
              onClick={() => {
                setConfirm(false);
                set({ mode: "full" });
              }}
            >
              {t("goals.fullOn")}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirm(false)}>
              {t("common.cancel")}
            </Button>
          </div>
        </div>
      ) : (
        <p className="text-[12px] leading-snug text-muted">{t(`goals.modeHint.${a.mode}`)}</p>
      )}
      <div className="flex flex-col gap-1.5">
        <div className="flex items-baseline gap-2 text-[12px]">
          <span className="text-muted">{t("goals.today")}</span>
          <span className={cx("font-medium tabular-nums", over ? "text-warning" : "text-fg")}>{t("goals.spentOf", { spent: formatUsd(spent), cap: formatUsd(cap) })}</span>
          {!limitsOpen && (
            <button type="button" onClick={() => setLimits((v) => !v)} className="ml-auto rounded px-1 text-[12px] font-medium text-muted hover:text-fg" aria-expanded={limits}>
              {t("goals.limits")}
            </button>
          )}
        </div>
        <div className="h-1 overflow-hidden rounded-full bg-surface-2" role="meter" aria-valuemin={0} aria-valuemax={cap} aria-valuenow={spent} aria-label={t("goals.today")}>
          <div className={cx("h-full rounded-full transition-[width] duration-500", over ? "bg-warning" : "bg-fg/70")} style={{ width: `${Math.max(share * 100, spent > 0 ? 2 : 0)}%` }} />
        </div>
        {held && (
          <div className="flex items-center gap-2 pt-1 text-[12px] text-warning">
            <span className="min-w-0 flex-1">{t("goals.heldToday")}</span>
            <Button size="sm" onClick={() => act(() => addToday(view.agentId, step))}>
              {t("goals.addToday", { usd: formatUsd(step) })}
            </Button>
          </div>
        )}
      </div>
      {limits && (
        <div className={cx("animate-fade", !limitsOpen && "border-t border-hairline pt-2.5")}>
          <AutonomyLimits view={view} />
        </div>
      )}
    </div>
  );
}
