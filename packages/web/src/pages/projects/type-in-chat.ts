// "New project", "New task": the agent's dialog opens with the request typed in the person's words, for them to
// finish and send (the interface law: everything is made in the chat).

import { agentPath } from "../../lib/team";
import { refreshTeam, session, team } from "../../state/app";
import { keepDraft } from "../../state/drafts";

export async function typeInChat(agentId: string | undefined, text: string, navigate: (path: string) => void): Promise<void> {
  const s = session.get();
  const id = agentId ?? s?.defaultAgent;
  if (!id) return;
  const members = team.get() ?? (await refreshTeam()) ?? [];
  const member = members.find((m) => m.agentId === id) ?? members.find((m) => m.agentId === s?.defaultAgent);
  if (!member) return;
  keepDraft(member.conversationId, text);
  navigate(agentPath(member.agentId, s?.defaultAgent));
}
