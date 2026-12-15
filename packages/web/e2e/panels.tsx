// Actual production panels with local fixture data. No hub, authentication or native commands.
import { desktopApp } from "../src/lib/desktop";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { LibrarySheet } from "../src/components/LibrarySheet";
import { PageViewer } from "../src/pages/chat/PageCard";
import { SettingsPanel } from "../src/components/SettingsPanel";
import { Modal } from "../src/components/ui";
import { openLibrary } from "../src/state/library";
import { editAgent, openPanel } from "../src/state/panel";
import { pages } from "../src/state/pages";
import { agents, groups } from "../src/state/app";
import { CommandPalette, openPalette } from "../src/components/CommandPalette";
import { LiveViewWindow } from "../src/components/LiveViewWindow";
import { MediaViewer } from "../src/components/viewer/MediaViewer";
import { MapCard } from "../src/pages/chat/MapCard";
import { addContribution, addLiveView, registry } from "../src/plugins/registry";
import { liveWindowActions } from "../src/plugins/liveview";
import { RightPane } from "../src/plugins/slots";
import { addFiles, pendingFiles } from "../src/state/attachments";
import { openViewer } from "../src/state/viewer";
import { PipelineStrip } from "../src/pages/projects/workflows/Pipeline";
import type { JobRun, WorkflowStage } from "@piomio/shared/workflows";
import "../src/index.css";

const params = new URLSearchParams(location.search);
if (params.get("platform") === "phone") {
  Reflect.deleteProperty(window, "piomioDesktop");
  document.documentElement.classList.add("owl-mobile");
} else if (desktopApp()?.overlayTitleBar) document.documentElement.classList.add("owl-titlebar");
const page = { id: "test", title: "Piomio: backlog", agentId: "assistant", createdAt: "2026-11-05T00:00:00Z", updatedAt: "2026-11-05T00:00:00Z", url: "about:blank", version: 1 };
pages.set([]);
agents.set([]);
groups.set([]);
if (params.get("panel") === "library") openLibrary("assistant");
if (params.get("panel") === "settings") openPanel();
if (params.get("panel") === "agents") openPanel("agents");
if (params.get("panel") === "agent") {
  agents.set([{ id: "assistant", name: "Assistant", description: "Answers, plans and hands work to the team", prompt: "", brains: [], initiative: 1, tools: ["*"], skills: [], policyProfile: "default", budget: { backgroundRunsPerDay: 30 }, source: "builtin" }]);
  editAgent("assistant");
}
if (params.get("panel") === "palette") openPalette();
if (params.get("panel") === "plugin") addContribution("fixture", "pane.right", { id: "fixture", title: "Plugin pane", component: () => <p>Plugin content</p> });
if (params.get("panel") === "live") {
  addLiveView("fixture", { id: "fixture", title: "Live view", component: () => <p>Live content</p> }).update({ active: true });
  liveWindowActions.expand(registry.get().liveViews[0].key);
}
if (["media", "edit"].includes(params.get("panel") ?? "")) {
  const canvas = document.createElement("canvas");
  canvas.width = 640;
  canvas.height = 400;
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#256d70";
  context.fillRect(0, 0, 640, 400);
  const blob = await new Promise<Blob>(resolve => canvas.toBlob(blob => resolve(blob!), "image/png"));
  addFiles("fixture", [new File([blob], "fixture.png", { type: "image/png" })]);
  openViewer({ kind: "pending", conversationId: "fixture" }, `pending:${pendingFiles("fixture")[0].id}`, { edit: params.get("panel") === "edit" });
}

// A project task's workflow as its page shows it: a code node working for hours, parallel checks and reviews after it.
const claude = { brain: "claude-code" };
const stripStages: WorkflowStage[] = [
  { id: "plan", title: "План", nodes: [{ id: "plan", kind: "agent", title: "План изменений", thinking: claude, workspace: "read" }] },
  { id: "code", title: "Реализация в ветке", nodes: [{ id: "code", kind: "code", title: "Реализация", thinking: claude }] },
  { id: "checks", title: "Тесты, сборка, линтеры", nodes: [{ id: "checks", kind: "run", title: "pnpm verify", commands: ["pnpm verify"] }] },
  { id: "review", title: "Ревью другим агентом", nodes: [
    { id: "review", kind: "review", title: "Код-ревью (вторая модель)", thinking: { brain: "codex" } },
    { id: "review-2", kind: "review", title: "Ревью", thinking: claude },
  ] },
  { id: "approve", title: "Одобрение владельца", nodes: [{ id: "approve", kind: "gate", title: "Владелец: merge?" }] },
  { id: "merge", title: "PR, CI, merge", nodes: [{ id: "merge", kind: "ship", title: "PR → зелёный CI → squash-merge в main (stage; прод — при PROD_DEPLOY≠false)" }] },
];
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
// It comes alive as on the page: the coder starts (its time and brain show up) and its card gets opened.
const idle: Record<string, JobRun> = { plan: { status: "passed", attempts: 1, startedAt: hoursAgo(16), endedAt: hoursAgo(15.5), summary: "Ниже план для стадии «Реализация». Код я не трогал.", cost: { usd: 1.84 } } };
const working: Record<string, JobRun> = { ...idle, code: { status: "running", attempts: 1, startedAt: hoursAgo(15.47) } };
function StripFixture() {
  const [live, setLive] = useState(false);
  useEffect(() => { const id = setTimeout(() => setLive(true), 300); return () => clearTimeout(id); }, []);
  return <div data-strip data-live={live || undefined} className="relative bg-surface"><div className="no-scrollbar overflow-x-auto px-4 pt-2 pb-3">
    <PipelineStrip stages={stripStages} jobs={live ? working : idle} at={1} size="full" selected={live ? "code" : undefined} onSelect={() => {}} />
  </div></div>;
}

function Fixture() {
  const [open, setOpen] = useState(true);
  return <>
    <div style={{ position: "fixed", inset: 0, background: "#ff00ff" }}>Underlying chat must stay covered</div>
    {params.get("panel") === "library" && <LibrarySheet />}
    {params.get("panel") === "page" && open && <PageViewer page={page} conversationId="fixture" onClose={() => setOpen(false)} />}
    {["settings", "agents", "agent"].includes(params.get("panel") ?? "") && <SettingsPanel />}
    {params.get("panel") === "modal" && <Modal open={open} title="Connection card" onClose={() => setOpen(false)}><div style={{ height: "150vh" }}>Tall card</div></Modal>}
    {params.get("panel") === "plugin" && <div style={{ position: "relative", display: "flex", height: "100dvh", justifyContent: "flex-end" }}><RightPane open={open} onClose={() => setOpen(false)} /></div>}
    {params.get("panel") === "live" && <LiveViewWindow />}
    {params.get("panel") === "palette" && <CommandPalette />}
    {["media", "edit"].includes(params.get("panel") ?? "") && <MediaViewer />}
    {params.get("panel") === "strip" && <StripFixture />}
    {params.get("panel") === "map" && <div style={{ position: "relative", paddingTop: 100 }}><MapCard part={{ type: "map", lat: 43.2, lon: 76.9, title: "Fixture map" }} /></div>}
  </>;
}
createRoot(document.getElementById("root")!).render(<Fixture />);
