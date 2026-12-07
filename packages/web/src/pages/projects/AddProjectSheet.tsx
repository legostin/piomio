// "Add a project": a folder picker on one of the person's computers (one folder at a time, names only), what adding
// the chosen folder would do (as it is, made a repository, allowed first on a paired computer), and one button that
// says exactly that. The chat stays the other way to the same thing ("or ask in the chat").

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useLocation } from "wouter";
import { ArrowUp, ChevronRight, Folder, GitBranch } from "lucide-react";
import type { FolderCheck, Machine } from "@piomio/shared";
import { api, errorText } from "../../lib/api";
import { Button, cx, Input, Modal, Select, Spinner } from "../../components/ui";
import { session } from "../../state/app";
import { addProject, checkFolder, listFolders, type FolderList } from "../../state/projects";
import { typeInChat } from "./type-in-chat";
import { RepoList } from "./RepoList";
import { t } from "../../i18n";

const HERE = "local";
const lastKey = (machine: string) => `piomio.projects.lastFolder.${machine}`;
const lastFolder = (machine: string): string | undefined => {
  try {
    return localStorage.getItem(lastKey(machine)) ?? undefined;
  } catch {
    return undefined;
  }
};
const keepFolder = (machine: string, path: string) => {
  try {
    localStorage.setItem(lastKey(machine), path);
  } catch {
    /* private mode */
  }
};

function size(bytes: number): string {
  const [n, unit] = bytes >= 1e9 ? [bytes / 1e9, "gigabyte"] : bytes >= 1e6 ? [bytes / 1e6, "megabyte"] : [Math.max(bytes / 1e3, bytes ? 0.1 : 0), "kilobyte"];
  return new Intl.NumberFormat(document.documentElement.lang || undefined, { style: "unit", unit, unitDisplay: "short", maximumFractionDigits: 1 }).format(n);
}

/** The computers that can hold projects: this one, and paired ones online that are not Windows. */
function computers(list: Machine[]): Array<{ id: string; name: string }> {
  return [
    { id: HERE, name: t("projects.add.thisComputer") },
    ...list.filter((m) => !m.sameHost && m.status === "online" && !/windows/i.test(m.info?.os ?? "")).map((m) => ({ id: m.id, name: m.name })),
  ];
}

export function AddProjectSheet({ open, onClose, onNavigate }: { open: boolean; onClose: () => void; onNavigate?: () => void }) {
  const [, navigate] = useLocation();
  const [machines, setMachines] = useState<Array<{ id: string; name: string }>>([{ id: HERE, name: t("projects.add.thisComputer") }]);
  const [machine, setMachine] = useState(HERE);
  const [list, setList] = useState<FolderList | null>(null);
  const [typed, setTyped] = useState("");
  const [listError, setListError] = useState<string>();
  const [selected, setSelected] = useState<string>();
  const [check, setCheck] = useState<FolderCheck | null>(null);
  const [checking, setChecking] = useState(false);
  const [name, setName] = useState("");
  // A folder of repositories: the order their work merges in (the person may change it).
  const [order, setOrder] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const checkSeq = useRef(0);

  // Which folder is checked: the one chosen in the list, or the one the picker is in.
  const inspect = (m: string, path: string) => {
    const seq = ++checkSeq.current;
    setSelected(path);
    setCheck(null);
    setError(undefined);
    setChecking(true);
    checkFolder(m, path)
      .then((c) => {
        if (seq !== checkSeq.current) return;
        setCheck(c);
        setName(c.name);
        setOrder(c.kind === "repos" ? c.repos.map((r) => r.path) : []);
      })
      .catch((e) => seq === checkSeq.current && setError(errorText(e)))
      .finally(() => seq === checkSeq.current && setChecking(false));
  };

  const go = async (m: string, path?: string, fallback = true) => {
    setListError(undefined);
    try {
      const l = await listFolders(m, path);
      setList(l);
      setTyped(l.path);
      keepFolder(m, l.path);
      inspect(m, l.path);
    } catch (e) {
      // A folder remembered from before may be gone: start at the home.
      if (path && fallback) return go(m, undefined, false);
      setListError(errorText(e));
    }
  };

  useEffect(() => {
    if (!open) return;
    setList(null);
    setCheck(null);
    setError(undefined);
    void go(machine, lastFolder(machine));
    void api
      .get<Machine[]>("/api/machines")
      .then((l) => setMachines(computers(l)))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const pickMachine = (m: string) => {
    setMachine(m);
    setList(null);
    void go(m, lastFolder(m));
  };

  const close = () => {
    checkSeq.current++;
    setBusy(false);
    onClose();
  };

  const openProject = (id: string) => {
    close();
    onNavigate?.();
    navigate(`/projects/${encodeURIComponent(id)}`);
  };

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!check || checking || busy || check.kind === "refused") return;
    if (check.project) return openProject(check.project.id);
    setBusy(true);
    setError(undefined);
    try {
      const p = await addProject({
        machine: check.machine,
        path: check.kind === "repo" ? check.root : check.path,
        ...(name.trim() && name.trim() !== check.name ? { name: name.trim() } : {}),
        init: check.kind === "init",
        allow: !!check.needsAllow,
        ...(check.kind === "repos" ? { repos: order } : {}),
      });
      openProject(p.id);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  const action = !check || check.kind === "refused" ? t("projects.add.add") : check.project ? t("projects.add.open", { name: check.project.name }) : check.needsAllow ? t("projects.add.allow") : check.kind === "init" ? t("projects.add.init") : t("projects.add.add");
  const computerName = machines.find((m) => m.id === machine)?.name ?? machine;

  return (
    <Modal
      open={open}
      onClose={close}
      title={t("projects.add.title")}
      footer={
        <div className="flex w-full items-center justify-between gap-3">
          <button
            type="button"
            className="press text-[13px] text-muted hover:text-fg"
            onClick={() => {
              close();
              void typeInChat(session.get()?.defaultAgent, t("projects.newRequest"), navigate);
              onNavigate?.();
            }}
          >
            {t("projects.add.orChat")}
          </button>
          <Button type="submit" form="add-project" variant="primary" loading={busy} disabled={!check || checking || check.kind === "refused"}>
            {action}
          </Button>
        </div>
      }
    >
      <form id="add-project" onSubmit={(e) => void submit(e)} className="flex flex-col gap-3">
        {machines.length > 1 && (
          <Select aria-label={t("projects.add.computer")} value={machine} onChange={(e) => pickMachine(e.target.value)}>
            {machines.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </Select>
        )}
        <div className="flex items-center gap-2">
          <button
            type="button"
            title={t("projects.add.up")}
            aria-label={t("projects.add.up")}
            disabled={!list?.parent}
            onClick={() => list?.parent && void go(machine, list.parent)}
            className="press flex size-9 shrink-0 items-center justify-center rounded-lg border border-border text-muted hover:bg-surface-2 hover:text-fg disabled:opacity-40"
          >
            <ArrowUp className="size-4" />
          </button>
          <Input
            aria-label={t("projects.add.path")}
            value={typed}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            onChange={(e) => setTyped(e.target.value)}
            onKeyDown={(e) => {
              // Enter in the path line goes there; it does not add.
              if (e.key === "Enter") {
                e.preventDefault();
                if (typed.trim()) void go(machine, typed.trim(), false);
              }
            }}
            className="font-mono text-[12.5px]"
          />
        </div>

        <div className="h-64 overflow-y-auto rounded-xl border border-hairline">
          {!list && !listError && (
            <div className="flex h-full items-center justify-center">
              <Spinner />
            </div>
          )}
          {listError && <div className="p-3 text-[13px] text-danger">{listError}</div>}
          {list && list.entries.length === 0 && <div className="p-3 text-[13px] text-muted">{t("projects.add.empty")}</div>}
          {list?.entries.map((f) => (
            <div
              key={f.path}
              role="button"
              tabIndex={0}
              onClick={() => inspect(machine, f.path)}
              onDoubleClick={() => void go(machine, f.path)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  e.stopPropagation();
                  void go(machine, f.path);
                } else if (e.key === " ") {
                  e.preventDefault();
                  inspect(machine, f.path);
                }
              }}
              className={cx(
                "press group flex h-9 cursor-default items-center gap-2 px-3 text-[13.5px] outline-none focus-visible:bg-row-hover",
                selected === f.path ? "bg-row-active" : "hover:bg-row-hover",
                f.projectId && "text-muted",
              )}
            >
              {f.repo ? <GitBranch className="size-4 shrink-0 text-muted" aria-label={t("projects.add.repo")} /> : <Folder className="size-4 shrink-0 text-muted" />}
              <span className="min-w-0 flex-1 truncate">{f.name}</span>
              {f.projectId && <span className="shrink-0 text-[12px] text-muted">{t("projects.add.isProject")}</span>}
              <button
                type="button"
                tabIndex={-1}
                title={t("projects.add.inside")}
                aria-label={t("projects.add.inside")}
                onClick={(e) => {
                  e.stopPropagation();
                  void go(machine, f.path);
                }}
                className="press flex size-7 shrink-0 items-center justify-center rounded-md text-muted opacity-60 hover:bg-surface-2 hover:text-fg group-hover:opacity-100"
              >
                <ChevronRight className="size-4" />
              </button>
            </div>
          ))}
        </div>

        <div className="min-h-[3.25rem] text-[13px] leading-relaxed" aria-live="polite">
          {checking && <span className="text-muted">{t("projects.add.checking")}</span>}
          {!checking && check && <CheckLine check={check} here={check.path === list?.path} computer={computerName} name={name} onName={setName} order={order} onOrder={setOrder} />}
          {error && <div className="text-danger">{error}</div>}
        </div>
      </form>
    </Modal>
  );
}

/** `here`: the folder the picker is in, not one the person chose: a refusal there only asks to pick one. */
function CheckLine({ check, here, computer, name, onName, order, onOrder }: { check: FolderCheck; here: boolean; computer: string; name: string; onName: (v: string) => void; order: string[]; onOrder: (v: string[]) => void }) {
  if (check.kind === "refused") return here ? <div className="text-muted">{t("projects.add.pick")}</div> : <div className="text-danger">{check.reason}</div>;
  if (check.project) return <div className="text-muted">{t("projects.add.already", { name: check.project.name })}</div>;
  // A capped walk counted only part of the folder: both numbers are a floor.
  const capped = check.kind === "init" && check.preview.capped;
  const files = check.kind === "init" ? (capped ? t("projects.add.filesMany", { n: new Intl.NumberFormat(document.documentElement.lang || undefined).format(check.preview.files) }) : t("projects.add.files", { n: check.preview.files })) : "";
  return (
    <div className="flex flex-col gap-2">
      <label className="flex items-center gap-2">
        <span className="shrink-0 text-muted">{t("projects.add.name")}</span>
        <Input value={name} onChange={(e) => onName(e.target.value)} maxLength={80} className="h-8" />
      </label>
      {check.kind === "repo" && check.baseBranch && <div className="text-muted">{t("projects.add.repoLine", { base: check.baseBranch })}</div>}
      {check.kind === "init" && <div className="text-muted">{t("projects.add.initLine", { files, size: capped ? t("projects.add.sizeAtLeast", { size: size(check.preview.bytes) }) : size(check.preview.bytes) })}</div>}
      {check.kind === "repos" && (
        <>
          <div className="text-muted">{t("projects.add.reposLine", { n: check.repos.length })}</div>
          <RepoList repos={order.flatMap((path) => check.repos.filter((r) => r.path === path))} onOrder={onOrder} />
          {check.loose.length > 0 && <div className="text-[12px] text-muted">{t("projects.repos.loose", { files: check.loose.join(", ") })}</div>}
        </>
      )}
      {check.needsAllow && <div>{t("projects.add.allowLine", { computer, allowed: check.needsAllow.allowed.join(", ") || "—" })}</div>}
    </div>
  );
}
