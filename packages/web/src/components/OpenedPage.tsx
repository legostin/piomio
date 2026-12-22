// The page a favorite's tile opened (state/page-view.ts), over everything. What the page asks goes to the chat it was
// made in, else to its agent's dialog.

import { useEffect } from "react";
import { useStore } from "../lib/store";
import { ensureTeam, team } from "../state/app";
import { closePage, openedPage } from "../state/page-view";
import { ensurePages, pages } from "../state/pages";
import { PageViewer } from "../pages/chat/PageCard";

export function OpenedPage() {
  const id = useStore(openedPage);
  const list = useStore(pages);
  const members = useStore(team);
  useEffect(() => {
    if (!id) return;
    ensurePages();
    ensureTeam();
  }, [id]);
  const page = id ? list?.find((p) => p.id === id) : undefined;
  // The page is gone: nothing stays open behind the person's back.
  useEffect(() => {
    if (id && list && !page) closePage();
  }, [id, list, page]);
  if (!page) return null;
  const conversationId = page.conversationId ?? members?.find((m) => m.agentId === page.agentId)?.conversationId ?? "";
  return <PageViewer page={page} conversationId={conversationId} onClose={closePage} />;
}
