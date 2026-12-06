// "New workflow": the popular ways to run agent work as cards with their pipeline, a blank start, and the chat as the
// other way ("describe it in the chat"). A pick opens the builder with the template's copy.

import { useEffect, useState } from "react";
import { useLocation } from "wouter";
import { MessageSquare, Plus } from "lucide-react";
import type { Project } from "@piomio/shared";
import { WORKFLOW_TEMPLATE_IDS, type WorkflowTemplateId } from "@piomio/shared/workflow-templates";
import type { Workflow } from "@piomio/shared/workflows";
import { errorText } from "../../../lib/api";
import { useStore } from "../../../lib/store";
import { blankWorkflow } from "../../../lib/workflows";
import { session } from "../../../state/app";
import { loadTemplates, workflowTemplates, type WorkflowTemplate } from "../../../state/workflows";
import { ErrorNote, Modal, Spinner } from "../../../components/ui";
import { typeInChat } from "../type-in-chat";
import { PipelineStrip } from "./Pipeline";
import { t } from "../../../i18n";

const known = (id: string): id is WorkflowTemplateId => (WORKFLOW_TEMPLATE_IDS as string[]).includes(id);
/** A template's name and description in the interface language (the catalog's, else the hub's). */
export const templateName = (x: WorkflowTemplate): string => (known(x.id) ? t(`workflow.template.${x.id}.name`) : x.name);
const templateHint = (x: WorkflowTemplate): string => (known(x.id) ? t(`workflow.template.${x.id}.description`) : x.description);

export function TemplateGallery({ project, open, onClose, onPick }: { project: Project; open: boolean; onClose: () => void; onPick: (w: Workflow) => void }) {
  const list = useStore(workflowTemplates);
  const s = useStore(session);
  const [, navigate] = useLocation();
  const [error, setError] = useState<string>();
  useEffect(() => {
    if (!open) return;
    setError(undefined);
    loadTemplates(project.id).catch((e) => setError(errorText(e)));
  }, [open, project.id]);
  const first = !project.workflows?.length;
  const pick = (w: Workflow) => onPick({ ...w, id: "", ...(first ? { isDefault: true } : {}) });
  return (
    <Modal open={open} onClose={onClose} title={t("workflow.gallery.title")} wide>
      <p className="-mt-1 mb-4 text-[13px] text-muted">{t("workflow.gallery.hint")}</p>
      {error && !list && <ErrorNote onRetry={() => void loadTemplates(project.id).catch((e) => setError(errorText(e)))}>{error}</ErrorNote>}
      {!list && !error && (
        <div className="flex justify-center py-10">
          <Spinner />
        </div>
      )}
      {list && (
        <div className="grid gap-2.5 sm:grid-cols-2">
          {list.map((x) => (
            <button
              key={x.id}
              type="button"
              onClick={() => pick({ ...x.workflow, name: templateName(x), template: x.id })}
              className="press group flex flex-col gap-3 overflow-hidden rounded-xl border border-hairline bg-surface p-3.5 text-left transition-colors hover:border-fg/25 hover:bg-surface-2/40"
            >
              <div>
                <div className="text-[13.5px] font-semibold">{templateName(x)}</div>
                <div className="mt-0.5 line-clamp-2 text-[12.5px] leading-snug text-muted">{templateHint(x)}</div>
              </div>
              <div className="no-scrollbar -mx-3.5 mt-auto overflow-x-auto px-3.5">
                <PipelineStrip stages={x.workflow.stages} size="icons" />
              </div>
            </button>
          ))}
          <button
            type="button"
            onClick={() => pick(blankWorkflow(t("workflow.gallery.blankName")))}
            className="press flex flex-col justify-center gap-1 rounded-xl border border-dashed border-border p-3.5 text-left text-muted transition-colors hover:border-fg/30 hover:text-fg"
          >
            <span className="flex items-center gap-1.5 text-[13.5px] font-semibold">
              <Plus className="size-4" />
              {t("workflow.gallery.blank")}
            </span>
            <span className="text-[12.5px] leading-snug">{t("workflow.gallery.blankHint")}</span>
          </button>
        </div>
      )}
      <div className="mt-4 flex justify-center">
        <button
          type="button"
          onClick={() => {
            onClose();
            void typeInChat(project.lead ?? s?.defaultAgent, t("workflow.gallery.chatRequest", { project: project.name }), navigate);
          }}
          className="press inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-[12.5px] text-muted hover:bg-surface-2 hover:text-fg"
        >
          <MessageSquare className="size-3.5" />
          {t("workflow.gallery.inChat")}
        </button>
      </div>
    </Modal>
  );
}
