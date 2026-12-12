// "Delete this task?": the confirmation behind "Delete" in a task's menu (the task's page and a project task's page).
// A task that is over goes for good with its thread; a project task's worktree goes too, and the dialog says so.

import { useState } from "react";
import type { Task } from "@piomio/shared";
import { errorText } from "../lib/api";
import { deleteTask } from "../state/taskActions";
import { toast } from "../state/toast";
import { t } from "../i18n";
import { Button, Modal } from "./ui";

export function DeleteTaskDialog({ task, open, onClose, onGone }: { task: Pick<Task, "id" | "conversationId" | "projectId" | "title" | "worktree">; open: boolean; onClose: () => void; /** The hub deleted it: leave its page (replacing it in the history: there is nothing to come back to). */ onGone: () => void }) {
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      await deleteTask(task, onGone);
      toast(t("task.deleted"), "success");
      onClose();
    } catch (e) {
      toast(errorText(e), "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t("task.deleteTitle", { title: task.title || t("task.untitled") })}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            {t("common.cancel")}
          </Button>
          <Button variant="danger" loading={busy} onClick={() => void go()}>
            {t("agentMenu.delete")}
          </Button>
        </>
      }
    >
      <p className="text-sm">{t(task.worktree ? "task.deleteTextWorktree" : "task.deleteText")}</p>
    </Modal>
  );
}
