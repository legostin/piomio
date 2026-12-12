// The hub's own answer while no brain works: sign Claude Code, Codex or Kimi Code in (installing it first where the hub
// can), or give a key where the hub takes keys (PIOMIO_API_KEYS). It shows where the hub put it after an unanswered message, at the end of a dialog that has none yet, and
// alone on a new hub's first screen (FirstRun.tsx). Live from /api/setup; once a brain works it shrinks to one line and
// the agent takes over. On a new hub the empty dialog of the default agent then asks the hub to open the intro.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, CircleCheck, RefreshCw } from "lucide-react";
import type { SetupState } from "@piomio/shared";
import { api, ApiError, errorText } from "../lib/api";
import { keepTrying, type Trying } from "../lib/backoff";
import { useStore } from "../lib/store";
import { cliRows, introDue, newest, showGate } from "../lib/setup";
import { conversations, hubEvents, session, useConversationMessages } from "../state/app";
import { BrainLoginCard } from "./BrainLoginCard";
import { PluginSetupCard, VaultGate } from "./SecretCards";
import { Button, Spinner } from "./ui";
import { t } from "../i18n";

/**
 * The setup state of an agent (the default agent when none is given), reloaded when brains, keys or plugins change.
 * A request the hub did not answer is made again by itself, later each time: `failures` counts them in a row, `error`
 * holds the hub's words for the last one, `retry` asks at once.
 */
export function useSetupState(agentId: string | undefined, enabled = true) {
  const [state, setState] = useState<SetupState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [failures, setFailures] = useState(0);
  const query = agentId ? `?agent=${encodeURIComponent(agentId)}` : "";
  // Brains come in one by one as the hub starts, each with an event: only the newest answer counts.
  const ticket = useMemo(newest, []);
  const trying = useRef<Trying>(undefined);
  const load = useCallback(() => {
    const current = ticket();
    trying.current?.stop();
    trying.current = keepTrying(() => api.get<SetupState>(`/api/setup${query}`), {
      done: (s) => {
        if (!current()) return;
        setState(s);
        setError(null);
        setFailures(0);
      },
      failed: (e, n) => {
        if (!current()) return;
        setError(errorText(e));
        setFailures(n);
      },
      // What the hub refused (a 4xx) it will refuse again: only no answer or a failure of its own is asked again.
      again: (e) => !(e instanceof ApiError) || e.status === 0 || e.status >= 500,
    });
  }, [query, ticket]);
  useEffect(() => {
    if (!enabled) return;
    load();
    const off = hubEvents.on((e) => {
      // agents.updated: the user picked a brain for the agent in the chat header.
      if (e.type === "brains.updated" || e.type === "agents.updated" || e.type === "plugins.updated" || e.type === "vault.state" || (e.type === "brain.login" && e.data.status === "succeeded")) load();
    });
    return () => {
      off();
      trying.current?.stop();
    };
  }, [load, enabled]);
  const refresh = async () => {
    const current = ticket();
    const s = await api.post<SetupState>("/api/setup/refresh", agentId ? { agent: agentId } : {});
    if (!current()) return;
    setState(s);
    setError(null);
    setFailures(0);
  };
  return { state, error, failures, refresh, retry: load };
}

/** The card a `brain_setup` part stands for, in the conversation it was added to. */
export function BrainSetupCard({ conversationId }: { conversationId: string }) {
  const agentId = useStore(conversations).find((c) => c.id === conversationId)?.agentId;
  const { state, error, refresh } = useSetupState(agentId);
  if (!state) return error ? <div className="my-2 text-sm text-danger">{error}</div> : <Spinner />;
  return <SetupCardView state={state} refresh={refresh} />;
}

/**
 * The card at the end of a dialog where nothing was written yet and no brain works; on a new hub with a brain, the
 * default agent's empty dialog asks the hub to open the intro, and the agent speaks first.
 */
export function SetupGate({ conversationId, agentId }: { conversationId: string; agentId?: string }) {
  const conv = useConversationMessages(conversationId);
  const { state, refresh } = useSetupState(agentId);
  const main = useStore(session)?.mainConversationId === conversationId;
  const due = conv.loaded && introDue(conv.messages, state, main);
  const asked = useRef(false);
  useEffect(() => {
    if (!due || asked.current) return;
    asked.current = true;
    api.post("/api/setup/intro", {}).catch(() => {
      asked.current = false;
    });
  }, [due]);
  if (!conv.loaded || !state || !showGate(conv.messages, state)) return null;
  return <SetupCardView state={state} refresh={refresh} />;
}

/** `bare`: without its own title and words, under a screen that says them (FirstRun.tsx). */
export function SetupCardView({ state, refresh, bare }: { state: SetupState; refresh: () => Promise<void>; bare?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (state.usable) {
    const names = state.brains.filter((b) => b.signedIn).map((b) => b.label);
    return (
      <div className="flex items-center justify-center gap-1.5 text-sm text-muted">
        <CircleCheck className="size-4 text-success" />
        {names.length ? t("brainSetup.connected", { name: names.join(", ") }) : t("brainSetup.ready")}
      </div>
    );
  }

  const check = async () => {
    setBusy(true);
    setError(null);
    try {
      await refresh();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const rows = cliRows(state);
  return (
    <div className="animate-in w-full rounded-xl border border-accent/30 bg-surface p-4 shadow-card">
      {!bare && (
        <>
          <div className="mb-1 font-semibold">{t("brainSetup.title")}</div>
          <p className="mb-3 text-sm text-muted">{rows.length ? t(state.apiKeys ? "brainSetup.intro" : "brainSetup.introPlans") : t(state.apiKeys ? "brainSetup.introKeys" : "brainSetup.introNone")}</p>
        </>
      )}
      <div className="flex flex-col gap-3">
        {rows.map((b) => (
          <div key={b.ref} className="flex flex-col gap-1 rounded-xl bg-surface-2/70 px-2.5 py-2">
            <BrainLoginCard brainRef={b.ref} compact install={!b.installed && b.canInstall} />
            {!b.installed && !b.canInstall && <div className="text-xs text-muted">{b.detail ?? t("brainSetup.notInstalled")}</div>}
          </div>
        ))}
        {state.apiKeys && (
          <details className="group" open={!rows.length}>
            <summary className="flex cursor-pointer list-none items-center gap-1 text-[13px] font-medium text-accent-text">
              {t("brainSetup.apiKeys")} <ChevronDown className="size-3.5 transition-transform group-open:rotate-180" />
            </summary>
            <div className="mt-2">
              <VaultGate>
                <PluginSetupCard pluginId="brain-api" bare />
              </VaultGate>
            </div>
          </details>
        )}
      </div>
      <div className="mt-3 flex items-center gap-2">
        <Button variant="ghost" size="sm" icon={<RefreshCw className="size-3.5" />} loading={busy} onClick={() => void check()}>
          {t("brainSetup.checkAgain")}
        </Button>
        <span className="text-xs text-muted">{t("brainSetup.checkAgainHint")}</span>
      </div>
      {error && <div className="mt-1 text-xs text-danger">{error}</div>}
    </div>
  );
}
