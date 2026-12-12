// The project's Info panel (the top bar's Info button): what it is and how its work is done (description, working
// principles), its facts (version, repository and where it lives, stack, links, notes, computer and folder, base
// branch), its workflows and tasks in numbers, and which of the team's agents may work on it. Every field is edited
// in place; the hub's detected values show until the person sets their own. The chat does the same (project_update).

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useLocation } from "wouter";
import { ExternalLink, MessageSquare, Plus, X } from "lucide-react";
import type { Project } from "@piomio/shared";
import type { ProjectMeta } from "@piomio/shared/workflows";
import { errorText } from "../../lib/api";
import { relativeTime } from "../../lib/format";
import { useStore } from "../../lib/store";
import { agents, ensureAgents, ensureMachineActivity, machineActivity, session } from "../../state/app";
import { patchProject, projectInfo, rescanProject, setProjectRepos, type ProjectInfo, type ProjectPatch } from "../../state/workflows";
import { toast } from "../../state/toast";
import { AgentAvatar } from "../../components/AgentAvatar";
import { Button, cx, IconButton, Spinner, Toggle } from "../../components/ui";
import { typeInChat } from "./type-in-chat";
import { RepoList } from "./RepoList";
import { forgeName, forgeOf } from "./workflows/kinds";
import { t } from "../../i18n";

export function ProjectInfoPanel({ project, onClose }: { project: Project; onClose: () => void }) {
  const [, navigate] = useLocation();
  const s = useStore(session);
  const [info, setInfo] = useState<ProjectInfo>();
  const [failed, setFailed] = useState<string>();
  const machines = useStore(machineActivity);
  useEffect(() => ensureMachineActivity(), []);
  useEffect(() => {
    let alive = true;
    projectInfo(project.id).then(
      (i) => alive && (setInfo(i), setFailed(undefined)),
      (e) => alive && setFailed(errorText(e)),
    );
    return () => {
      alive = false;
    };
    // The numbers are read again when the project changes (a workflow saved, a field edited).
  }, [project.id, project.updatedAt]);

  const save = async (patch: ProjectPatch) => {
    try {
      await patchProject(project.id, patch);
    } catch (e) {
      toast(errorText(e), "error");
    }
  };
  const meta: ProjectMeta = project.meta ?? {};
  const found: ProjectInfo["detected"] = info?.detected ?? {};
  // The Bitbucket API needs a token: its vault reference, never the token (forges are added by meta.forgeToken).
  const forgeToken = (meta as ProjectMeta & { forgeToken?: string }).forgeToken;
  const setMeta = (patch: Partial<ProjectMeta>) => {
    const next: Record<string, unknown> = { ...meta, ...patch };
    for (const k of Object.keys(next)) if (next[k] === undefined || next[k] === "" || (Array.isArray(next[k]) && !(next[k] as unknown[]).length)) delete next[k];
    void save({ meta: next as ProjectMeta });
  };
  const repo = meta.repoUrl ?? found.repoUrl;
  const forge = meta.forge ?? found.forge ?? forgeOf(project);
  const computer = machines?.find((m) => m.id === project.machine)?.name ?? (project.machine === "local" ? t("projects.add.thisComputer") : project.machine);
  const stats = info?.stats;
  // A project of many repositories: the repository, its base and its last commit are each repository's own.
  const many = !!project.repos?.length;

  return (
    <aside className="animate-slide flex h-full w-full flex-col bg-surface">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-hairline pr-2 pl-4">
        <span className="min-w-0 flex-1 truncate text-[14px] font-semibold">{t("projects.info.title")}</span>
        <IconButton label={t("common.close")} onClick={onClose}>
          <X className="size-4" />
        </IconButton>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        <div className="flex flex-col gap-5">
          <Editable label={t("projects.info.description")} value={project.description} placeholder={t("projects.info.descriptionPlaceholder")} multiline onSave={(v) => save({ description: v })} />
          <Editable label={t("projects.info.principles")} value={project.instructions} placeholder={t("projects.info.principlesPlaceholder")} multiline onSave={(v) => save({ instructions: v })} />

          <dl className="grid grid-cols-[minmax(0,7.5rem)_minmax(0,1fr)] items-baseline gap-x-3 gap-y-2.5 text-[13px]">
            <Fact label={t("projects.info.version")}>
              <Inline value={meta.version} detected={found.version} onSave={(v) => setMeta({ version: v })} mono />
            </Fact>
            {!many && <Fact label={t("projects.info.repo")}>
              <Inline
                value={meta.repoUrl}
                detected={found.repoUrl}
                onSave={(v) => setMeta({ repoUrl: v })}
                render={
                  repo ? (
                    <a href={repo} target="_blank" rel="noreferrer" className="inline-flex min-w-0 items-center gap-1 text-link hover:underline">
                      <span className="truncate">{repo.replace(/^https?:\/\//, "")}</span>
                      <ExternalLink className="size-3 shrink-0" />
                    </a>
                  ) : undefined
                }
              />
              {forge && <span className="mt-0.5 block text-[11.5px] text-muted">{forgeName(forge)}</span>}
            </Fact>}
            {forge === "bitbucket" && (
              <Fact label={t("projects.info.forgeToken")}>
                <Inline value={forgeToken} onSave={(v) => setMeta({ forgeToken: v.trim() } as Partial<ProjectMeta>)} mono />
                <span className="mt-0.5 block text-[11.5px] text-muted">{t("projects.info.forgeTokenHint")}</span>
              </Fact>
            )}
            <Fact label={t("projects.info.stack")}>
              <Inline
                value={meta.stack?.join(", ")}
                detected={found.stack?.join(", ")}
                onSave={(v) => setMeta({ stack: v.split(",").map((x) => x.trim()).filter(Boolean) })}
                render={
                  (meta.stack ?? found.stack)?.length ? (
                    <span className="flex flex-wrap gap-1">
                      {(meta.stack ?? found.stack)!.map((x) => (
                        <span key={x} className="rounded-md bg-surface-2 px-1.5 py-0.5 text-[11.5px]">
                          {x}
                        </span>
                      ))}
                    </span>
                  ) : undefined
                }
              />
            </Fact>
            <Fact label={t("projects.info.computer")}>
              <span className="block truncate">{computer}</span>
              <span className="block truncate font-mono text-[11.5px] text-muted" title={project.path}>
                {project.path}
              </span>
            </Fact>
            {!many && (
              <Fact label={t("projects.info.base")}>
                <span className="font-mono text-[12.5px]">{project.baseBranch}</span>
              </Fact>
            )}
            {!many && found.lastCommit && (
              <Fact label={t("projects.info.lastCommit")}>
                <span className="line-clamp-2 block">{found.lastCommit.subject}</span>
                <span className="block font-mono text-[11.5px] text-muted">
                  {found.lastCommit.sha.slice(0, 7)}
                  {found.lastCommit.at && <span className="font-sans"> · {relativeTime(found.lastCommit.at)}</span>}
                </span>
              </Fact>
            )}
            <Fact label={t("projects.info.workflows")}>{t("projects.info.workflowsCount", { n: project.workflows?.length ?? 0 })}</Fact>
            <Fact label={t("projects.info.tasks")}>
              {stats ? (
                <span className="flex flex-wrap gap-x-2 gap-y-0.5">
                  <span>{t("projects.info.statWorking", { n: stats.working })}</span>
                  {stats.needsYou > 0 && <span className="text-warning">{t("projects.info.statNeedsYou", { n: stats.needsYou })}</span>}
                  <span className="text-muted">{t("projects.info.statDone", { n: stats.done })}</span>
                  {stats.failed > 0 && <span className="text-danger">{t("projects.info.statFailed", { n: stats.failed })}</span>}
                </span>
              ) : failed ? (
                <span className="text-muted">—</span>
              ) : (
                <Spinner size={13} />
              )}
            </Fact>
          </dl>

          <Repositories project={project} info={info} />

          <Links value={meta.links ?? found.links ?? []} onSave={(links) => setMeta({ links })} />
          <Notes value={meta.notes ?? {}} onSave={(notes) => setMeta({ notes: Object.keys(notes).length ? notes : undefined })} />
          <Access project={project} onSave={(agents) => save({ agents })} />

          <button
            type="button"
            onClick={() => void typeInChat(project.lead ?? s?.defaultAgent, t("projects.info.chatRequest", { project: project.name }), navigate)}
            className="press inline-flex items-center gap-1.5 self-start rounded-lg px-1.5 py-1 text-[12.5px] text-muted hover:bg-surface-2 hover:text-fg"
          >
            <MessageSquare className="size-3.5" />
            {t("projects.info.inChat")}
          </button>
        </div>
      </div>
    </aside>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-[12.5px] text-muted">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </>
  );
}

/** A labelled text that turns into a field on a click and saves when it loses the focus (Escape: as it was). */
function Editable({ label, value, placeholder, multiline, onSave }: { label: string; value?: string; placeholder: string; multiline?: boolean; onSave: (v: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value ?? "");
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!editing) setDraft(value ?? "");
  }, [value, editing]);
  useEffect(() => {
    const el = ref.current;
    if (!editing || !el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [draft, editing]);
  const done = () => {
    setEditing(false);
    if (draft.trim() !== (value ?? "").trim()) onSave(draft.trim());
  };
  return (
    <section>
      <h3 className="mb-1 text-[12px] font-semibold tracking-wide text-muted uppercase">{label}</h3>
      {editing ? (
        <textarea
          ref={ref}
          autoFocus
          rows={multiline ? 3 : 1}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={done}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              setDraft(value ?? "");
              setEditing(false);
            }
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey || !multiline)) {
              e.preventDefault();
              done();
            }
          }}
          className="w-full resize-none rounded-lg border border-muted bg-surface px-2.5 py-1.5 text-[13.5px] leading-relaxed outline-none ring-[3px] ring-fg/10"
        />
      ) : (
        <button
          type="button"
          onClick={() => setEditing(true)}
          className={cx("-mx-2.5 block w-[calc(100%+20px)] rounded-lg px-2.5 py-1.5 text-left text-[13.5px] leading-relaxed whitespace-pre-wrap transition-colors hover:bg-surface-2", !value && "text-muted/70")}
        >
          {value || placeholder}
        </button>
      )}
    </section>
  );
}

/** A fact edited in place: the person's value, else the detected one (muted), else "Add". */
function Inline({ value, detected, onSave, render, mono }: { value?: string; detected?: string; onSave: (v: string) => void; render?: ReactNode; mono?: boolean }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const shown = value ?? detected;
  if (editing)
    return (
      <input
        autoFocus
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          setEditing(false);
          if (draft.trim() !== (value ?? "")) onSave(draft.trim());
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          if (e.key === "Escape") setEditing(false);
        }}
        className={cx("h-7 w-full rounded-md border border-muted bg-surface px-2 text-[13px] outline-none ring-[3px] ring-fg/10", mono && "font-mono text-[12.5px]")}
      />
    );
  return (
    <span className="group/inline flex min-w-0 items-center gap-1.5">
      {shown ? (
        <span className={cx("min-w-0", mono && "font-mono text-[12.5px]", !value && "text-fg/80")}>{render ?? shown}</span>
      ) : (
        <span className="text-muted/60">—</span>
      )}
      {!value && detected && <span className="shrink-0 text-[11px] text-muted" title={t("projects.info.detectedHint")}>{t("projects.info.detected")}</span>}
      <button
        type="button"
        onClick={() => {
          setDraft(shown ?? "");
          setEditing(true);
        }}
        className="shrink-0 rounded px-1 text-[11.5px] text-muted opacity-0 transition-opacity group-hover/inline:opacity-100 hover:text-fg focus-visible:opacity-100"
      >
        {t("projects.info.edit")}
      </button>
    </span>
  );
}

function Links({ value, onSave }: { value: Array<{ label: string; url: string }>; onSave: (v: Array<{ label: string; url: string }>) => void }) {
  const [adding, setAdding] = useState(false);
  const [label, setLabel] = useState("");
  const [url, setUrl] = useState("");
  const add = () => {
    const u = url.trim();
    if (!u) return setAdding(false);
    onSave([...value, { label: label.trim() || u.replace(/^https?:\/\//, ""), url: /^[a-z]+:\/\//i.test(u) ? u : `https://${u}` }]);
    setLabel("");
    setUrl("");
    setAdding(false);
  };
  return (
    <section>
      <ListTitle label={t("projects.info.links")} onAdd={() => setAdding(true)} />
      <div className="flex flex-col gap-0.5">
        {value.map((l, i) => (
          <div key={l.url + i} className="group/row flex items-center gap-2 rounded-md py-0.5">
            <a href={l.url} target="_blank" rel="noreferrer" className="inline-flex min-w-0 items-center gap-1 text-[13px] text-link hover:underline">
              <span className="truncate">{l.label}</span>
              <ExternalLink className="size-3 shrink-0" />
            </a>
            <RemoveButton label={l.label} onClick={() => onSave(value.filter((_, j) => j !== i))} />
          </div>
        ))}
        {!value.length && !adding && <p className="text-[12.5px] text-muted/70">{t("projects.info.noLinks")}</p>}
        {adding && (
          <div className="mt-1 flex flex-col gap-1.5">
            <input autoFocus value={label} onChange={(e) => setLabel(e.target.value)} placeholder={t("projects.info.linkLabel")} className="h-8 rounded-md border border-border bg-surface px-2 text-[13px] outline-none focus:border-muted" />
            <input
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && add()}
              onBlur={(e) => !e.currentTarget.parentElement?.contains(e.relatedTarget as Node) && add()}
              placeholder="https://…"
              className="h-8 rounded-md border border-border bg-surface px-2 font-mono text-[12.5px] outline-none focus:border-muted"
            />
          </div>
        )}
      </div>
    </section>
  );
}

function Notes({ value, onSave }: { value: Record<string, string>; onSave: (v: Record<string, string>) => void }) {
  const [adding, setAdding] = useState(false);
  const [key, setKey] = useState("");
  const [val, setVal] = useState("");
  const add = () => {
    if (key.trim() && val.trim()) onSave({ ...value, [key.trim()]: val.trim() });
    setKey("");
    setVal("");
    setAdding(false);
  };
  const entries = Object.entries(value);
  return (
    <section>
      <ListTitle label={t("projects.info.notes")} onAdd={() => setAdding(true)} />
      <dl className="flex flex-col gap-1">
        {entries.map(([k, v]) => (
          <div key={k} className="group/row flex items-baseline gap-2 text-[13px]">
            <dt className="shrink-0 text-muted">{k}</dt>
            <dd className="min-w-0 flex-1 break-words">{v}</dd>
            <RemoveButton
              label={k}
              onClick={() => {
                const { [k]: _gone, ...rest } = value;
                onSave(rest);
              }}
            />
          </div>
        ))}
      </dl>
      {!entries.length && !adding && <p className="text-[12.5px] text-muted/70">{t("projects.info.noNotes")}</p>}
      {adding && (
        <div className="mt-1 flex gap-1.5" onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && add()}>
          <input autoFocus value={key} onChange={(e) => setKey(e.target.value)} placeholder={t("projects.info.noteKey")} className="h-8 w-28 rounded-md border border-border bg-surface px-2 text-[13px] outline-none focus:border-muted" />
          <input value={val} onChange={(e) => setVal(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} placeholder={t("projects.info.noteValue")} className="h-8 min-w-0 flex-1 rounded-md border border-border bg-surface px-2 text-[13px] outline-none focus:border-muted" />
        </div>
      )}
    </section>
  );
}

function ListTitle({ label, onAdd }: { label: string; onAdd: () => void }) {
  return (
    <div className="mb-1 flex items-center justify-between">
      <h3 className="text-[12px] font-semibold tracking-wide text-muted uppercase">{label}</h3>
      <button type="button" aria-label={t("projects.info.add", { what: label })} title={t("projects.info.add", { what: label })} onClick={onAdd} className="press flex size-6 items-center justify-center rounded-md text-muted hover:bg-surface-2 hover:text-fg">
        <Plus className="size-3.5" />
      </button>
    </div>
  );
}

function RemoveButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" aria-label={t("common.removeItem", { value: label })} onClick={onClick} className="shrink-0 rounded p-0.5 text-muted opacity-0 group-hover/row:opacity-100 hover:bg-surface-2 hover:text-fg focus-visible:opacity-100">
      <X className="size-3" />
    </button>
  );
}

/** Which of the team's agents may see and work on the project. */
function Access({ project, onSave }: { project: Project; onSave: (agents: string[]) => void }) {
  const team = (useStore(agents) ?? []).filter((a) => !a.archived);
  useEffect(() => ensureAgents(), []);
  const on = (id: string) => !project.agents?.length || project.agents.includes(id);
  const set = (id: string, v: boolean) => {
    const now = team.filter((a) => on(a.id)).map((a) => a.id);
    const next = v ? [...new Set([...now, id])] : now.filter((x) => x !== id);
    if (next.length) onSave(next);
  };
  return (
    <section>
      <h3 className="mb-0.5 text-[12px] font-semibold tracking-wide text-muted uppercase">{t("projects.info.agents")}</h3>
      <p className="mb-2 text-[12px] leading-snug text-muted">{project.agents?.length ? t("projects.info.agentsHint") : t("projects.info.agentsAll")}</p>
      <div className="flex flex-col gap-1">
        {team.map((a) => (
          <div key={a.id} className="flex items-center gap-2.5 py-0.5">
            <AgentAvatar id={a.id} name={a.name} avatar={a.avatar} size={22} />
            <span className="min-w-0 flex-1 truncate text-[13.5px]">{a.name}</span>
            <Toggle checked={on(a.id)} disabled={on(a.id) && team.filter((x) => on(x.id)).length === 1} onChange={(v) => set(a.id, v)} label={<span className="sr-only">{a.name}</span>} />
          </div>
        ))}
      </div>
    </section>
  );
}

/**
 * A project of many repositories: their merge order (dragged to change) and the loose files at its folder. A project
 * of one repository: only a quiet "Several repositories here?" that looks at its folder and offers to take them all.
 */
function Repositories({ project, info }: { project: Project; info?: ProjectInfo }) {
  const [found, setFound] = useState<Awaited<ReturnType<typeof rescanProject>>>();
  const [looking, setLooking] = useState(false);
  const [busy, setBusy] = useState(false);
  const order = async (paths: string[], o: { switch?: boolean } = {}) => {
    setBusy(true);
    try {
      await setProjectRepos(project.id, paths, o);
      setFound(undefined);
    } catch (e) {
      toast(errorText(e), "error");
    } finally {
      setBusy(false);
    }
  };
  if (project.repos?.length)
    return (
      <section>
        <h3 className="mb-1.5 text-[12px] font-semibold tracking-wide text-muted uppercase">{t("projects.repos.title")}</h3>
        <RepoList repos={project.repos.map((r) => ({ ...r, url: r.repoUrl ?? info?.repos?.find((x) => x.path === r.path)?.detected.repoUrl }))} onOrder={(paths) => !busy && void order(paths)} />
        {!!info?.loose?.length && <p className="mt-1.5 text-[12px] leading-snug text-muted">{t("projects.repos.loose", { files: info.loose.join(", ") })}</p>}
      </section>
    );
  const look = async () => {
    setLooking(true);
    try {
      setFound(await rescanProject(project.id));
    } catch (e) {
      toast(errorText(e), "error");
    } finally {
      setLooking(false);
    }
  };
  if (!found)
    return (
      <button type="button" onClick={() => void look()} disabled={looking} className="press -mt-2 self-start rounded px-0 text-[12px] text-muted hover:text-fg disabled:opacity-60">
        {looking ? t("projects.repos.looking") : t("projects.repos.several")}
      </button>
    );
  if (found.repos.length < 2) return <p className="-mt-2 text-[12px] text-muted">{t("projects.repos.onlyOne")}</p>;
  return (
    <section>
      <h3 className="mb-1.5 text-[12px] font-semibold tracking-wide text-muted uppercase">{t("projects.repos.title")}</h3>
      <RepoList repos={found.repos} onOrder={(paths) => setFound({ ...found, repos: paths.map((p) => found.repos.find((r) => r.path === p)!) })} />
      <div className="mt-2 flex items-center gap-2">
        <Button variant="primary" size="sm" loading={busy} onClick={() => void order(found.repos.map((r) => r.path), { switch: true })}>
          {t("projects.repos.switch", { n: found.repos.length })}
        </Button>
        <Button variant="ghost" size="sm" onClick={() => setFound(undefined)}>
          {t("common.cancel")}
        </Button>
      </div>
    </section>
  );
}
