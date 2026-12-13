import { useState } from "react";
import { api, errorText } from "../../lib/api";
import { approvals } from "../../lib/approve";
import { Button } from "../../components/ui";
import { t } from "../../i18n";
import { ReadWebButton } from "./ReadWebButton";

/**
 * The card's buttons, as in any agent: allow once, allow always (a rule from the card) unless there is none to make, or
 * deny; on a task's network or link card also "read any site in this task" (`readWeb`).
 */
export function ApprovalActions({ approvalId, network = false, always = true, readWeb = false }: { approvalId: string; network?: boolean; always?: boolean; readWeb?: boolean }) {
  const [busy, setBusy] = useState<"approve" | "always" | "deny" | "readWeb" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const answer = async (kind: "approve" | "always" | "deny") => {
    setBusy(kind);
    setError(null);
    try {
      if (kind === "deny") await api.post(`/api/approvals/${encodeURIComponent(approvalId)}`, { decision: "deny" });
      // Backed out of Face ID on the phone: nothing was answered, the buttons are back.
      else if (!(await approvals.approve(approvalId, kind === "always"))) setBusy(null);
    } catch (e) {
      setError(t("message.approval.failed", { error: errorText(e) }));
      setBusy(null);
    }
  };
  return (
    <div className="mt-3 flex flex-col gap-1.5">
      <div className="flex gap-2">
        <Button variant="primary" className="flex-1" loading={busy === "approve"} disabled={busy !== null} onClick={() => void answer("approve")}>
          {t(network ? "message.network.once" : "message.approval.approve")}
        </Button>
        <Button variant="secondary" className="flex-1" loading={busy === "deny"} disabled={busy !== null} onClick={() => void answer("deny")}>
          {t("message.approval.deny")}
        </Button>
      </div>
      {always && (
        <button
          type="button"
          className="self-center px-2 py-1 text-xs font-medium text-muted hover:text-fg disabled:opacity-50"
          disabled={busy !== null}
          onClick={() => void answer("always")}
        >
          {t("message.approval.always")}
        </button>
      )}
      {readWeb && <ReadWebButton approvalId={approvalId} disabled={busy !== null && busy !== "readWeb"} onBusy={(b) => setBusy(b ? "readWeb" : null)} />}
      {error && (
        <div className="text-xs break-words text-danger" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}

