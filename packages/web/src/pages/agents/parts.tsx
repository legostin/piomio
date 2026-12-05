// The parts an agent's settings are made of, shared by its page (AgentSettings.tsx), the agents list and the chat
// cards: the look, the initiative, where it thinks.

import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, CornerDownRight, Monitor, X } from "lucide-react";
import type { AgentAvatar as AgentAvatarValue, Computer } from "@piomio/shared";
import { AVATAR_COLORS, AVATAR_PALETTE, AVATAR_SHAPES } from "@piomio/shared/avatar";
import { useStore } from "../../lib/store";
import { api } from "../../lib/api";
import { anywhereList, chosenComputer, noteWhere, type WhereMemory, type WhereValue } from "../../lib/agent-settings";
import { brainMachine, brainName, brainReady, brains, brainStatus, ensureBrains, findBrain, normalizeBrainRef } from "../../state/brains";
import { t, type MessageKey } from "../../i18n";
import { AgentAvatar } from "../../components/AgentAvatar";
import { Badge, Button, cx, IconButton, Input, Loading } from "../../components/ui";

const INITIATIVE: Array<{ value: 0 | 1 | 2; title: MessageKey; text: MessageKey }> = [
  { value: 0, title: "agents.initiative0", text: "agents.initiative0Text" },
  { value: 1, title: "agents.initiative1", text: "agents.initiative1Text" },
  { value: 2, title: "agents.initiative2", text: "agents.initiative2Text" },
];

/** The computers an agent may be bound to (GET /api/computers): undefined while loading, [] when the hub has none to say. */
export function useComputers(): Computer[] | undefined {
  const [list, setList] = useState<Computer[]>();
  useEffect(() => {
    let live = true;
    api
      .get<Computer[]>("/api/computers")
      .then((l) => live && setList(Array.isArray(l) ? l : []))
      .catch(() => live && setList([]));
    return () => {
      live = false;
    };
  }, []);
  return list;
}

/** The computer a binding names: by its id, or by a machine that serves it (another replica's, own-node.ts). */
export const computerOf = (id: string, computers: Computer[] | undefined) => computers?.find((c) => c.id === id || c.aliases?.includes(id));

/** The names of the computers an agent is bound to, for people. */
export const computerNames = (ids: string[], computers: Computer[] | undefined) => ids.map((id) => computerOf(id, computers)?.name ?? id).join(", ");

export function BrainsEditor({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const list = useStore(brains);
  useEffect(() => ensureBrains(), []);
  const suggestions = (list ?? []).map((b) => b.ref);
  const [draft, setDraft] = useState("");
  const move = (i: number, d: number) => {
    const next = value.slice();
    const [x] = next.splice(i, 1);
    next.splice(i + d, 0, x);
    onChange(next);
  };
  const add = (ref: string) => {
    const r = ref.trim();
    if (r && !value.some((v) => normalizeBrainRef(v) === normalizeBrainRef(r))) onChange([...value, r]);
    setDraft("");
  };
  const taken = new Set(value.map(normalizeBrainRef));
  const free = suggestions.filter((s) => !taken.has(normalizeBrainRef(s)));
  return (
    <div className="flex flex-col gap-2">
      {value.length === 0 && <div className="text-sm text-muted">{t("agents.brainsEmpty")}</div>}
      <ol className="flex flex-col gap-1.5">
        {value.map((b, i) => (
          <li key={b} className="flex items-center gap-2 rounded-xl border border-border bg-surface-2/60 py-1 pr-1 pl-3">
            <span className="w-5 text-xs text-muted">{i + 1}.</span>
            <span className="min-w-0 flex-1 truncate text-sm" title={b}>
              {brainName(b, list)}
            </span>
            {(() => {
              const row = findBrain(list, b);
              if (!row) return <Badge>{t("brains.status.notConnected")}</Badge>;
              if (brainReady(row)) return null;
              const st = brainStatus(row);
              return <Badge tone={st.tone}>{st.label}</Badge>;
            })()}
            <IconButton label={t("agents.moveUp")} disabled={i === 0} onClick={() => move(i, -1)} className="size-7">
              <ArrowUp className="size-3.5" />
            </IconButton>
            <IconButton label={t("agents.moveDown")} disabled={i === value.length - 1} onClick={() => move(i, 1)} className="size-7">
              <ArrowDown className="size-3.5" />
            </IconButton>
            <IconButton label={t("common.remove")} onClick={() => onChange(value.filter((x) => x !== b))} className="size-7">
              <X className="size-3.5" />
            </IconButton>
          </li>
        ))}
      </ol>
      <div className="flex gap-2">
        <Input
          value={draft}
          list="brain-refs"
          onChange={(e) => setDraft(e.target.value)}
          placeholder="claude-code@local, api:anthropic, codex@laptop…"
          className="font-mono"
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              add(draft);
            }
          }}
        />
        <Button onClick={() => add(draft)} disabled={!draft.trim()}>
          {t("common.add")}
        </Button>
        <datalist id="brain-refs">
          {free.map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
      </div>
      {free.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {free.slice(0, 8).map((s) => (
            <button key={s} type="button" onClick={() => add(s)} title={s} className="rounded-lg border border-dashed border-border px-2 py-0.5 text-xs text-muted hover:border-accent hover:text-accent-text">
              + {brainName(s, list)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** A brain's name without the computer it runs on ("Claude Code @ LEGOSTIN-PC" → "Claude Code"). */
export const withoutHost = (label: string) => label.replace(/ @ .+$/, "");

/**
 * The machines in a computer's brain refs: the hub's own comes first in GET /api/computers and names its brains
 * "@local"; a computer's aliases are the machines that serve it (a piomio-node beside the hub, another replica's).
 */
const refMachines = (c: Computer, computers: Computer[]) => new Set([c === computers[0] ? "local" : c.id, ...(c.aliases ?? [])]);

/** A brain's kind without the machine it runs on ("claude-code@mach_x" → "claude-code"), to show each once per computer. */
const brainKind = (ref: string) => normalizeBrainRef(ref).split("@")[0];

const chip = (on: boolean) =>
  cx(
    "inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-sm transition",
    on ? "border-accent bg-accent-soft text-accent-text" : "border-border text-muted hover:bg-surface-2 hover:text-fg",
  );

/**
 * Where the agent thinks: anywhere (the first ready brain of an ordered list), or a computer and a brain on it, to
 * which it is then bound (AgentDef.machines): only there, and while that computer is off its chat says so.
 * Another replica of the hub that has no machine serving its computer (nothing runs there now) shows only when chosen.
 * Every change is the caller's to save at once, so: a computer with no brain there is shown as tapped but not sent on
 * (an agent bound to it could think with nothing), and "Anywhere" brings back the list the agent had before it was bound.
 */
export function WhereItThinks({ value, onChange, memory }: { value: WhereValue; onChange: (v: WhereValue) => void; memory?: WhereMemory }) {
  const list = useStore(brains);
  useEffect(() => ensureBrains(), []);
  const computers = useComputers();
  // The "Anywhere" list as it last was: the caller's memory when it outlives this (a page with tabs), else its own.
  const own = useRef<WhereMemory>({});
  const remembered = memory ?? own.current;
  useEffect(() => noteWhere(remembered, value), [remembered, value]);
  // A computer tapped that has no brain: chosen for the eye only, until another choice or a brain appears there.
  const [empty, setEmpty] = useState<string>();
  if (!computers) return <Loading />;
  /** The computer's brains, each kind once: a ready one first, the hub's own "@local" before a machine's beside it. */
  const brainsOn = (id: string) => {
    const c = computers.find((x) => x.id === id);
    const refs = c ? refMachines(c, computers) : new Set([id]);
    const rank = (b: NonNullable<typeof list>[number]) => (brainReady(b) ? 0 : 2) + (brainMachine(b.ref) === "local" ? 0 : 1);
    const on = (list ?? []).filter((b) => refs.has(brainMachine(b.ref))).sort((a, b) => rank(a) - rank(b));
    return on.filter((b, i) => on.findIndex((x) => brainKind(x.ref) === brainKind(b.ref)) === i);
  };
  // The binding may name a computer by a machine that serves it: the chip is the computer's.
  const bound = value.machines[0] && (computerOf(value.machines[0], computers)?.id ?? value.machines[0]);
  const chosen = chosenComputer(empty, bound || undefined, (id) => brainsOn(id).length);
  const shown: Computer[] = [
    ...computers.filter((c) => !c.standby || c.id === chosen),
    ...value.machines.filter((id) => !computerOf(id, computers)).map((id) => ({ id, name: id, online: false })),
  ];
  const pick = (id: string | undefined) => {
    if (!id) {
      setEmpty(undefined);
      if (value.machines.length) onChange({ brains: anywhereList(remembered.list, value.brains), machines: [] });
      return;
    }
    const there = brainsOn(id);
    const kept = value.brains.find((r) => there.some((b) => normalizeBrainRef(b.ref) === normalizeBrainRef(r)));
    const first = kept ?? there.find(brainReady)?.ref ?? there[0]?.ref;
    if (!first) return setEmpty(id);
    setEmpty(undefined);
    onChange({ machines: [id], brains: [first] });
  };
  const there = chosen ? brainsOn(chosen) : [];
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("agents.computers")}>
        <button type="button" aria-pressed={!chosen} onClick={() => pick(undefined)} className={chip(!chosen)}>
          {t("agents.anywhere")}
        </button>
        {shown.map((c) => (
          <button key={c.id} type="button" aria-pressed={chosen === c.id} onClick={() => pick(c.id)} className={chip(chosen === c.id)}>
            <Monitor className="size-3.5" />
            {c.name}
            {!c.online && <span className="text-xs text-muted">{t("agents.computerOffline")}</span>}
          </button>
        ))}
      </div>
      {!chosen ? (
        <BrainsEditor value={value.brains} onChange={(b) => onChange({ brains: b, machines: [] })} />
      ) : there.length ? (
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t("agents.brainThere")}>
          <CornerDownRight className="size-4 text-muted" aria-hidden />
          {there.map((b) => {
            // A bound agent's brain is that kind on its computer, whichever machine serves it now.
            const on = !!value.brains[0] && brainKind(value.brains[0]) === brainKind(b.ref);
            const st = brainStatus(b);
            return (
              <button key={b.ref} type="button" aria-pressed={on} onClick={() => onChange({ machines: [chosen!], brains: [b.ref] })} className={chip(on)} title={b.probe?.detail}>
                {withoutHost(b.label)}
                {!brainReady(b) && <Badge tone={st.tone}>{st.label}</Badge>}
              </button>
            );
          })}
        </div>
      ) : (
        <div className="text-sm text-muted">{t("agents.noBrainsThere")}</div>
      )}
    </div>
  );
}

/** Colour swatches and shape tiles; the big preview (unless the caller shows the avatar itself) wears the agent's face. */
export function AvatarPicker({
  value,
  onChange,
  name,
  id,
  preview = true,
  disabled,
}: {
  value: AgentAvatarValue;
  onChange: (v: AgentAvatarValue) => void;
  name: string;
  /** The agent's id, for its face (a new agent's face comes from its name until it has one). */
  id?: string;
  preview?: boolean;
  disabled?: boolean;
}) {
  return (
    <div className="flex flex-col items-center gap-5 sm:flex-row sm:items-start">
      {preview && (
        <div className="hero-halo flex size-32 shrink-0 items-center justify-center rounded-3xl bg-surface-2/70">
          <AgentAvatar avatar={value} id={id} name={name || "?"} size={96} />
        </div>
      )}
      <div className="flex w-full min-w-0 flex-col gap-4">
        <div>
          <div className="mb-2 text-sm font-medium">{t("agents.avatarColor")}</div>
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={t("agents.avatarColor")}>
            {AVATAR_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                role="radio"
                aria-checked={value.color === c}
                aria-label={t(`avatar.color.${c}` as MessageKey)}
                title={t(`avatar.color.${c}` as MessageKey)}
                disabled={disabled}
                onClick={() => onChange({ ...value, color: c })}
                className={cx("press size-8 rounded-full shadow-[inset_0_1px_0_rgb(255_255_255/0.35)] transition", value.color === c ? "ring-2 ring-accent ring-offset-2 ring-offset-surface" : "hover:scale-110")}
                style={{ background: `linear-gradient(180deg, ${AVATAR_PALETTE[c].top}, ${AVATAR_PALETTE[c].bottom})` }}
              />
            ))}
          </div>
        </div>
        <div>
          <div className="mb-2 text-sm font-medium">{t("agents.avatarShape")}</div>
          <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={t("agents.avatarShape")}>
            {AVATAR_SHAPES.map((sh) => (
              <button
                key={sh}
                type="button"
                role="radio"
                aria-checked={value.shape === sh}
                aria-label={t(`avatar.shape.${sh}` as MessageKey)}
                title={t(`avatar.shape.${sh}` as MessageKey)}
                disabled={disabled}
                onClick={() => onChange({ ...value, shape: sh })}
                className={cx(
                  "flex size-11 items-center justify-center rounded-xl border transition",
                  value.shape === sh ? "border-accent bg-accent-soft/60 ring-4 ring-accent/15" : "border-hairline hover:bg-surface-2",
                )}
              >
                <AgentAvatar avatar={{ color: value.color, shape: sh }} id={id} name={name} size={28} />
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

/** What stays on the list of an agent that works "code first" unless it says otherwise (core's CODE_KEEP_DEFAULT). */
export const CODE_KEEP_DEFAULT = ["browser_*", "memory_*"];

/** Proactivity as three choices with a line each; also used by the new-agent card in the chat. */
export function InitiativeChoice({ value, onChange, disabled }: { value: 0 | 1 | 2 | undefined; onChange: (v: 0 | 1 | 2) => void; disabled?: boolean }) {
  return (
    <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label={t("agents.initiative")}>
      {INITIATIVE.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          disabled={disabled}
          onClick={() => onChange(o.value)}
          aria-checked={value === o.value}
          className={cx(
            "rounded-xl border p-3 text-left transition disabled:opacity-60",
            value === o.value ? "border-accent bg-accent-soft/60 ring-2 ring-accent/20" : "border-border hover:bg-surface-2",
          )}
        >
          <div className="text-sm font-semibold">{t(o.title)}</div>
          <div className="mt-1 text-xs leading-relaxed text-muted">{t(o.text)}</div>
        </button>
      ))}
    </div>
  );
}
