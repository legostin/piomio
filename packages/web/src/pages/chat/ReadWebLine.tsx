// Under a task's line while it may read any site (core read-web.ts): saying so, and turning it off.
import { useState } from "react";
import type { Task } from "@piomio/shared";
import { api, errorText } from "../../lib/api";
import { cx } from "../../components/ui";
import { t } from "../../i18n";

const OVER = ["done", "failed", "cancelled"];

export function ReadWebLine({ taskId, readWeb, status, inset = "px-3.5" }: { taskId: string; readWeb?: boolean; status: Task["status"]; inset?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!readWeb || OVER.includes(status)) return null;
  const off = async () => {
    setBusy(true); setError(null);
    try { await api.post(`/api/tasks/${encodeURIComponent(taskId)}/read-web`, { on: false }); }
    catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  };
  return (
    <div className={cx("mt-1 flex items-baseline gap-1.5 text-xs text-muted", inset)}>
      <span>{t("task.readWeb")}</span>
      <span aria-hidden>·</span>
      <button type="button" className="font-medium hover:text-fg hover:underline disabled:opacity-50" disabled={busy} onClick={() => void off()}>
        {t("task.readWebOff")}
      </button>
      {error && <span role="alert" className="text-danger">{error}</span>}
    </div>
  );
}
