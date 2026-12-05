// Text fields of an agent's page: there is no Save button, so a field saves its text when the person leaves it.

import { useEffect, useRef, useState, type KeyboardEvent, type ReactElement } from "react";
import { pendingText, refusedText } from "../../lib/agent-settings";
import { t, type MessageKey } from "../../i18n";
import { Field, Input, Textarea } from "../../components/ui";

interface SavedTextProps {
  /** The saved text (the store's): the field follows it unless the person has changed it here. */
  value: string;
  /** Saves the text; false when it was not saved (the field keeps the text, marked as not saved). */
  onSave: (v: string) => Promise<boolean>;
  /** Why the text cannot be saved, or nothing. */
  check?: (v: string) => MessageKey | undefined;
  label: string;
  hint?: string;
  placeholder?: string;
  maxLength?: number;
  mono?: boolean;
  type?: "text" | "number";
  /** No label row above the field (one of several under a common label): the label names it for screen readers. */
  bare?: boolean;
  className?: string;
}

/**
 * The text a field shows and what its keys and focus do. The person's own text (`draft`) lives only while it differs
 * from the saved one: leaving the field saves it when `check` lets it, Escape drops it, unmounting saves it too.
 * A text the hub did not take comes back as the person's own, so nothing typed is lost: leaving the field tries again.
 */
function useSavedText(p: Pick<SavedTextProps, "value" | "onSave" | "check">, clean: (v: string) => string) {
  const [draft, setDraft] = useState<string>();
  const [error, setError] = useState<MessageKey>();
  const [saved, setSaved] = useState(false);
  const now = useRef({ draft, ...p, clean });
  now.current = { draft, ...p, clean };
  const mark = useRef<ReturnType<typeof setTimeout>>(undefined);
  const mounted = useRef(true);

  /** What leaving the field would save: the cleaned text when it changed and passes the check. */
  const pending = () => pendingText(now.current.draft, now.current.value, now.current.clean, now.current.check);

  const commit = () => {
    const next = pending();
    if (next && "error" in next) return setError(next.error);
    now.current.draft = undefined;
    setDraft(undefined);
    setError(undefined);
    if (!next) return;
    void now.current.onSave(next.text).then((ok) => {
      if (!mounted.current) return;
      const back = refusedText(ok, next.text, now.current.draft);
      if (back !== undefined) {
        now.current.draft = back;
        setDraft(back);
        setError("agentPage.notSaved");
      }
      if (!ok) return;
      setSaved(true);
      clearTimeout(mark.current);
      mark.current = setTimeout(() => setSaved(false), 1500);
    });
  };

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearTimeout(mark.current);
      // The page was left with the text changed (Back, another agent): it is saved the same way.
      const next = pending();
      if (next && "text" in next) void now.current.onSave(next.text);
    };
  }, []);

  return {
    text: draft ?? p.value,
    error,
    saved,
    onChange: (v: string) => {
      setDraft(v);
      if (error) setError(undefined);
    },
    onBlur: commit,
    /** Escape in a changed field puts the saved text back (and does not close the panel). */
    onKeyDown: (e: KeyboardEvent) => {
      if (e.key !== "Escape" || draft === undefined) return;
      e.stopPropagation();
      setDraft(undefined);
      setError(undefined);
    },
  };
}

function Frame({ p, f, children }: { p: SavedTextProps; f: ReturnType<typeof useSavedText>; children: ReactElement }) {
  if (p.bare)
    return (
      <div className="flex flex-col gap-1">
        {children}
        {f.error && <span className="text-xs text-danger">{t(f.error)}</span>}
      </div>
    );
  return (
    <Field
      label={
        <>
          {p.label}
          {f.saved && (
            <span role="status" className="animate-fade ml-2 text-xs font-normal text-muted">
              {t("agentPage.saved")}
            </span>
          )}
        </>
      }
      hint={p.hint}
      error={f.error && t(f.error)}
    >
      {children}
    </Field>
  );
}

/** A one-line field that saves when left; its text is trimmed. */
export function SavedInput(p: SavedTextProps): ReactElement {
  const f = useSavedText(p, (v) => v.trim());
  return (
    <Frame p={p} f={f}>
      <Input
        type={p.type}
        min={p.type === "number" ? 0 : undefined}
        value={f.text}
        aria-label={p.bare ? p.label : undefined}
        aria-invalid={f.error ? true : undefined}
        placeholder={p.placeholder}
        maxLength={p.maxLength}
        onChange={(e) => f.onChange(e.target.value)}
        onBlur={f.onBlur}
        onKeyDown={(e) => {
          f.onKeyDown(e);
          if (e.key === "Enter") e.currentTarget.blur();
        }}
        className={[p.mono ? "font-mono" : "", p.className ?? ""].join(" ").trim() || undefined}
      />
    </Frame>
  );
}

/** A long text that saves when left, as it was typed. */
export function SavedTextarea(p: SavedTextProps & { rows?: number }): ReactElement {
  const f = useSavedText(p, (v) => v);
  return (
    <Frame p={p} f={f}>
      <Textarea
        rows={p.rows}
        value={f.text}
        aria-label={p.bare ? p.label : undefined}
        aria-invalid={f.error ? true : undefined}
        placeholder={p.placeholder}
        maxLength={p.maxLength}
        onChange={(e) => f.onChange(e.target.value)}
        onBlur={f.onBlur}
        onKeyDown={f.onKeyDown}
        className={["text-[14px]", p.mono ? "font-mono" : "", p.className ?? ""].join(" ").trim()}
      />
    </Frame>
  );
}
