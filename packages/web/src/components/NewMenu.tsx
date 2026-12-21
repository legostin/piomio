// "New" beside the search: one menu for everything that can be made from the side column. Chat first: an agent, a
// group chat, a channel and a task are asked for in the chat with the default agent, in the person's words; a group
// chat also has its form (the second way), and a project its folder picker (the chat is the other way, from the sheet).

import { useState } from "react";
import { useLocation } from "wouter";
import { Bot, FolderGit2, ListPlus, ListTodo, Newspaper, SquarePen, UsersRound } from "lucide-react";
import { useStore } from "../lib/store";
import { errorText } from "../lib/api";
import type { MenuAnchor } from "../lib/menu";
import { agents } from "../state/app";
import { askInChat, startSetup } from "../state/ask";
import { addAgent } from "../state/panel";
import { toast } from "../state/toast";
import { GroupDialog } from "../pages/chat/GroupDialog";
import { AddProjectSheet } from "../pages/projects/AddProjectSheet";
import { ContextMenu, type MenuItem } from "./ContextMenu";
import { cx } from "./ui";
import { t } from "../i18n";

export function NewMenu({ onNavigate }: { onNavigate?: () => void }) {
  const [anchor, setAnchor] = useState<MenuAnchor | null>(null);
  const [group, setGroup] = useState(false);
  const [project, setProject] = useState(false);
  const agentList = useStore(agents);
  const [, navigate] = useLocation();
  // A group needs two agents: with one there is nobody to invite yet.
  const canGroup = (agentList ?? []).filter((a) => !a.archived).length >= 2;
  const asked = (work: Promise<unknown>) => {
    onNavigate?.();
    work.catch((e: unknown) => toast(errorText(e), "error"));
  };
  const icon = "size-4";
  const items: MenuItem[] = [
    {
      id: "agent",
      label: t("team.add"),
      icon: <Bot className={icon} />,
      onSelect: () => {
        addAgent();
        onNavigate?.();
      },
    },
    ...(canGroup
      ? [
          { id: "group", label: t("team.newGroup"), icon: <UsersRound className={icon} />, onSelect: () => asked(askInChat(undefined, t("team.ask.newGroup"), navigate)) },
          // Creating one opens it; the drawer on phones closes with the navigation.
          { id: "group-form", label: t("team.newGroupForm"), icon: <ListPlus className={icon} />, onSelect: () => setGroup(true) },
        ]
      : []),
    { id: "channel", label: t("channel.new"), icon: <Newspaper className={icon} />, onSelect: () => asked(startSetup("feed", navigate)) },
    { id: "task", label: t("tasks.new"), icon: <ListTodo className={icon} />, onSelect: () => asked(askInChat(undefined, t("tasks.ask.new"), navigate)) },
    { id: "project", label: t("projects.new"), icon: <FolderGit2 className={icon} />, divider: true, onSelect: () => setProject(true) },
  ];
  return (
    <>
      <button
        type="button"
        aria-label={t("side.new")}
        title={t("side.new")}
        aria-haspopup="menu"
        aria-expanded={!!anchor}
        // The menu closes on a press elsewhere: this press toggles it instead.
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setAnchor((open) => (open ? null : { box: { left: r.left, top: r.top, right: r.right, bottom: r.bottom } }));
        }}
        className={cx("press flex size-8 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-row-hover hover:text-fg", anchor && "bg-row-active text-fg")}
      >
        <SquarePen className="size-[17px]" />
      </button>
      {anchor && <ContextMenu anchor={anchor} items={items} label={t("side.new")} onClose={() => setAnchor(null)} />}
      <GroupDialog open={group} onClose={() => setGroup(false)} />
      <AddProjectSheet open={project} onClose={() => setProject(false)} onNavigate={onNavigate} />
    </>
  );
}
