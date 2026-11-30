// An agent's two lists of folders (the core's agent-folders.ts): what it only reads, and what it reads and writes. The
// person keeps them right on the agent's card in the chat and in its form; each change is saved at once. The chat does
// the same in words ("read my notes in ~/Documents/Notes": the agent asks on a card).

import { useEffect, useState, type FormEvent } from "react";
import { Folder, Plus, X } from "lucide-react";
import type { AgentFolder, Computer } from "@piomio/shared";
import { useStore } from "../lib/store";
import { api, errorText } from "../lib/api";
import { agents, session } from "../state/app";
import { toast } from "../state/toast";
import { Button, IconButton, Input, Select } from "./ui";
import { t } from "../i18n";

type Access = "read" | "write";
/** What the hub is asked to add (POST /api/agents/:id/folders). */
export interface FolderRequest {
  path: string;
  access: Access;
  machine?: string;
}

const accessOf = (f: AgentFolder): Access => (f.access === "read" ? "read" : "write");
const lastPart = (path: string) => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? path;
/** The computer a folder or a choice names: by its id, or by a machine that serves it. */
const computerOf = (id: string, computers: Computer[]) => computers.find((c) => c.id === id || c.aliases?.includes(id));

/**
 * The request for a folder typed into one of the lists; undefined for an empty path. The hub's own computer is the
 * default and is not named.
 */
export function folderRequest(path: string, access: Access, computer: string, computers: Computer[], hubName: string | undefined): FolderRequest | undefined {
  const p = path.trim();
  if (!p) return undefined;
  const chosen = computer ? computerOf(computer, computers) : undefined;
  const elsewhere = chosen && chosen.name !== hubName;
  return { path: p, access, ...(elsewhere ? { machine: chosen.id } : {}) };
}

function FolderList(p: {
  access: Access;
  folders: AgentFolder[];
  computers: Computer[];
  hubName?: string;
  onAdd: (r: FolderRequest) => Promise<void>;
  onRemove: (f: AgentFolder) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [path, setPath] = useState("");
  const [computer, setComputer] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const others = p.computers.filter((c) => !c.standby);

  const close = () => {
    setAdding(false);
    setPath("");
    setComputer("");
    setError(undefined);
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const request = folderRequest(path, p.access, computer, p.computers, p.hubName);
    if (!request) return;
    setBusy(true);
    setError(undefined);
    try {
      await p.onAdd(request);
      close();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="flex flex-col gap-2 rounded-2xl border border-border p-3">
      <div>
        <h4 className="text-sm font-medium">{t(p.access === "read" ? "agentFolders.read" : "agentFolders.write")}</h4>
        <p className="text-xs leading-relaxed text-muted">{t(p.access === "read" ? "agentFolders.readHint" : "agentFolders.writeHint")}</p>
      </div>
      {p.folders.length === 0 ? (
        <div className="text-sm text-muted">{t("agentFolders.empty")}</div>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {p.folders.map((f) => {
            const named = f.name.toLowerCase() !== lastPart(f.path).toLowerCase();
            const where = f.machine ? (computerOf(f.machine, p.computers)?.name ?? f.machine) : undefined;
            return (
              <li key={`${f.machine ?? ""}:${f.path}`} className="flex items-center gap-2.5 rounded-xl bg-surface-2 py-1.5 pr-1.5 pl-3">
                <Folder className="size-4 shrink-0 text-muted" aria-hidden />
                <div className="min-w-0 flex-1">
                  <div className="font-mono text-[13px] leading-snug break-all">{f.path}</div>
                  {(named || where) && <div className="text-xs text-muted">{[named ? f.name : undefined, where ? t("agentFolders.on", { computer: where }) : undefined].filter(Boolean).join(" · ")}</div>}
                </div>
                <IconButton label={t("agentFolders.remove", { name: f.name })} onClick={() => p.onRemove(f)} className="size-8 shrink-0">
                  <X className="size-4" />
                </IconButton>
              </li>
            );
          })}
        </ul>
      )}
      {adding ? (
        <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-2">
          <div className="flex flex-wrap gap-2">
            <Input
              autoFocus
              value={path}
              onChange={(e) => setPath(e.target.value)}
              placeholder="~/code/site"
              aria-label={t("agentFolders.path")}
              aria-invalid={!!error}
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              className="min-w-0 flex-1 basis-56 font-mono text-[13px]"
            />
            {others.length > 1 && (
              <Select value={computer} onChange={(e) => setComputer(e.target.value)} aria-label={t("agentFolders.computer")} className="basis-40">
                <option value="">{p.hubName ?? t("agentFolders.hubComputer")}</option>
                {others
                  .filter((c) => c.name !== p.hubName)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
              </Select>
            )}
          </div>
          {error && (
            <div role="alert" className="text-xs leading-relaxed text-danger">
              {error}
            </div>
          )}
          <div className="flex gap-2">
            <Button type="submit" size="sm" loading={busy} disabled={!path.trim()}>
              {t("agentFolders.addConfirm")}
            </Button>
            <Button size="sm" variant="ghost" onClick={close}>
              {t("common.cancel")}
            </Button>
          </div>
        </form>
      ) : (
        <div>
          <Button size="sm" variant="ghost" icon={<Plus className="size-4" />} onClick={() => setAdding(true)} className="-ml-2">
            {t("agentFolders.add")}
          </Button>
        </div>
      )}
    </section>
  );
}

/** The two lists, from what the agent keeps. */
export function AgentFoldersView(p: { folders: AgentFolder[]; computers: Computer[]; hubName?: string; onAdd: (r: FolderRequest) => Promise<void>; onRemove: (f: AgentFolder) => void }) {
  return (
    <div className="flex flex-col gap-2.5">
      {(["read", "write"] as const).map((access) => (
        <FolderList key={access} access={access} folders={p.folders.filter((f) => accessOf(f) === access)} computers={p.computers} hubName={p.hubName} onAdd={p.onAdd} onRemove={p.onRemove} />
      ))}
    </div>
  );
}

/** An agent's folders as the hub keeps them now, changed in place. */
export function AgentFolders({ agentId }: { agentId: string }) {
  const agent = useStore(agents)?.find((a) => a.id === agentId);
  const hubName = useStore(session)?.hubName;
  const [computers, setComputers] = useState<Computer[]>([]);
  useEffect(() => {
    let live = true;
    api
      .get<Computer[]>("/api/computers")
      .then((l) => live && setComputers(l))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  if (!agent) return null;

  const at = `/api/agents/${encodeURIComponent(agentId)}/folders`;
  const keep = (folders: AgentFolder[]) => agents.set((l) => l?.map((a) => (a.id === agentId ? { ...a, folders: folders.length ? folders : undefined } : a)) ?? l);
  return (
    <AgentFoldersView
      folders={agent.folders ?? []}
      computers={computers}
      hubName={hubName}
      onAdd={async (request) => keep((await api.post<{ folders: AgentFolder[] }>(at, request)).folders)}
      onRemove={(f) => {
        api
          .post<{ folders: AgentFolder[] }>(`${at}/remove`, { name: f.name })
          .then((r) => keep(r.folders))
          .catch((e) => toast(errorText(e), "error"));
      }}
    />
  );
}
