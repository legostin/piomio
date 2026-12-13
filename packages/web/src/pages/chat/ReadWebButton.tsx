// "Read any site in this task" on a task's network or link card (core read-web.ts): the person's yes to this card, and
// the task opens any public site from then on without asking. A card auto mode stopped gets it too.
import { useState } from "react";
import { Globe } from "lucide-react";
import { errorText } from "../../lib/api";
import { approvals } from "../../lib/approve";
import { t } from "../../i18n";

export function ReadWebButton({ approvalId, disabled = false, onBusy }: { approvalId: string; disabled?: boolean; onBusy?: (busy: boolean) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const allow = async () => {
    setBusy(true); onBusy?.(true); setError(null);
    try {
      if (!(await approvals.approve(approvalId, false, true))) { setBusy(false); onBusy?.(false); }
    } catch (e) {
      setError(t("message.approval.failed", { error: errorText(e) }));
      setBusy(false); onBusy?.(false);
    }
  };
  return (
    <>
      <button
        type="button"
        className="inline-flex items-center justify-center gap-1.5 self-center px-2 py-1 text-xs font-medium text-accent-text hover:underline disabled:opacity-50"
        disabled={disabled || busy}
        onClick={() => void allow()}
      >
        <Globe className="size-3.5" />
        {t("message.readWeb")}
      </button>
      {error && <div className="text-xs break-words text-danger" role="alert">{error}</div>}
    </>
  );
}
