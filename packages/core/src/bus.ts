// In-process event bus. Web clients and plugin subscribers are attached by the server and plugin host.

import type { Project, Review } from "@piomio/shared";
import type { AgentDraft, BrainLoginState, DeskBanner, DeviceNetwork, Favorite, Feed, FeedPost, GroupChat, InviteUsed, MachineActivity, PageView, RemoteView, ReplicaState, SpeechStatus, Stream, TeamMember, UiEvent } from "@piomio/shared";

/** A hub's launch or wake, as the leading hub tells its triggers. */
export interface HubStarted {
  /** The computer as agents name it: "local", or its replica id in a cluster. */
  machineId: string;
  name: string;
  reason: "launch" | "wake";
  /** When it was noted (ISO). */
  at: string;
  /** Seconds it was asleep, or since this hub last ran there; unset when not known. */
  awaySec?: number;
}

export type BusEvents = {
  "message.created": any;
  "message.updated": any;
  "message.delta": { id: string; conversationId: string; delta: string };
  "message.deleted": { id: string; conversationId: string };
  "conversation.updated": any;
  /** A turn started or ended in a conversation. */
  "conversation.activity": { conversationId: string; running: boolean };
  "team.updated": TeamMember;
  "group.updated": GroupChat;
  /** A group chat was deleted for good, with its conversation. */
  "group.deleted": { conversationId: string };
  /** A channel changed (settings, a run started or ended, new posts, read) or was deleted (feeds.ts). */
  "feed.updated": Feed;
  /** An agent's goals, autonomy or today's goal spend changed (goals/). */
  "goals.updated": { agentId: string; goalId?: string };
  "feed.deleted": { id: string };
  "feed.post": FeedPost;
  /** A page was made or changed (pages.ts), or deleted. */
  "page.updated": PageView;
  "page.deleted": { id: string };
  /** A data stream was made or its title, unit or keeping changed; deleted; new points of a series (gathered, at most
   *  one event a second per stream: [at ms, value]); a set's items changed (streams/store.ts). */
  "stream.updated": Stream;
  "stream.deleted": { id: string };
  "stream.points": { id: string; points: Array<[number, number]> };
  "stream.items": { id: string };
  "task.updated": any;
  /** A task was deleted for good, with its thread (Runner.deleteTask). */
  "task.deleted": { id: string; conversationId: string; projectId?: string };
  /** A review was made, marked or answered (projects/reviews.ts): the whole review. */
  "review.updated": Review;
  /** A project was made or changed (projects/). */
  "project.updated": Project;
  /** A project was deleted for good (it was in the archive). */
  "project.removed": { id: string };
  "notification.created": any;
  "notification.feedback": any;
  /** The Inbox's unread count changed (something came in, or the person read it). */
  "inbox.changed": { unread: number };
  /** Something that waits for the person may have come or gone without another event saying so (a held question). */
  "attention.touched": Record<string, never>;
  /** The list of what waits for the person changed (attention.ts). */
  "attention.changed": { count: number };
  /** A plain banner for the person's desktops (app.ts `banner`), and banners that have nothing to say any more. */
  "banner.show": DeskBanner;
  "banner.clear": { ids: string[] };
  "approval.created": any;
  /** An action the person asked for in their own words ran without a card (ToolSpec.asked). */
  "approval.asked": any;
  "approval.resolved": any;
  "vault.state": { state: string };
  /** Vault items written outside the console (a secret typed into the chat): ids only. */
  "vault.updated": { ids: string[] };
  "secret.request": any;
  /** A brain's sign-in from the chat changed (started, shows a code, finished). */
  "brain.login": BrainLoginState;
  "plugins.updated": Record<string, never>;
  "brains.updated": Record<string, never>;
  "agents.updated": Record<string, never>;
  /** The favorites changed (favorites.ts): the whole list. */
  "favorites.updated": Favorite[];
  /** An agent was deleted for good: the trigger engine drops its triggers, and plugins what they keep for it. */
  "agent.removed": { agentId: string };
  /** Skills came or went, or who has one changed (skills.ts SkillHolders). */
  "skills.updated": Record<string, never>;
  /** A new agent's draft in the chat changed (or became the agent). */
  "agent_draft.updated": AgentDraft;
  "settings.updated": Record<string, unknown>;
  /** A connected account (Google) came, went or broke. */
  "connections.updated": { provider: string };
  "machine.updated": any;
  /** Piomio began working on a computer: a launch, or a wake with someone at it (arrival.ts; signals as hub.started). */
  "hub.started": HubStarted;
  /** A removed machine record's computer paired again as `to` (machines.ts successor): what named `from` moves. */
  "machine.replaced": { from: string; to: string };
  /** A machine's setup (brains, keys, models, limit) changed. */
  "machine.setup": { machineId: string };
  /** A machine's gateway reported spend. */
  "machine.spend": { machineId: string };
  /** The cluster's replicas, who leads (cluster.ts). */
  "cluster.updated": ReplicaState[];
  /** Rows came from another replica: open apps re-read what they show. */
  "replica.synced": { tables: string[] };
  /** What every machine is doing now (activity.ts). */
  "machines.activity": MachineActivity[];
  /** An update came on offer for this hub or a machine, started or ended (self-update.ts). */
  "updates.changed": Record<string, never>;
  /** A computer was set to stay awake, or let sleep again, or its time ran out (keep-awake.ts). */
  "keepAwake.changed": { id: string };
  /** A phone paired, was renamed or revoked: listeners re-read the list. */
  "device.updated": { id: string };
  "devices.network": DeviceNetwork;
  /** A computer or a phone joined with an invite (invites.ts): the card that shows it closes. */
  "invite.used": InviteUsed;
  /** Access from anywhere changed state (remote.ts). */
  "remote.updated": RemoteView;
  /** The local speech engine changed: installed, a download's progress (≤ 4 a second), settings (speech/engine.ts). */
  "speech.status": SpeechStatus;
  "plugin.event": { pluginId: string; channel: string; payload: unknown };
};

export type BusEventName = keyof BusEvents;

export class EventBus {
  private handlers = new Map<string, Set<(p: any) => void>>();
  private anyHandlers = new Set<(name: string, p: any) => void>();

  on<K extends BusEventName>(name: K, cb: (payload: BusEvents[K]) => void): () => void {
    const set = this.handlers.get(name) ?? new Set();
    set.add(cb);
    this.handlers.set(name, set);
    return () => set.delete(cb);
  }

  onAny(cb: (name: string, payload: any) => void): () => void {
    this.anyHandlers.add(cb);
    return () => this.anyHandlers.delete(cb);
  }

  emit<K extends BusEventName>(name: K, payload: BusEvents[K]): void {
    for (const cb of this.handlers.get(name) ?? []) {
      try {
        cb(payload);
      } catch (e) {
        console.error(`[bus] handler for ${name} failed`, e);
      }
    }
    for (const cb of this.anyHandlers) {
      try {
        cb(name, payload);
      } catch (e) {
        console.error(`[bus] any-handler failed`, e);
      }
    }
  }
}

/** Map bus events to UI websocket events. */
export function toUiEvent(name: string, payload: any): UiEvent | null {
  switch (name) {
    case "message.created":
    case "message.updated":
    case "message.delta":
    case "message.deleted":
    case "conversation.updated":
    case "team.updated":
    case "group.updated":
    case "group.deleted":
    case "feed.updated":
    case "goals.updated":
    case "feed.deleted":
    case "feed.post":
    case "page.updated":
    case "page.deleted":
    case "stream.updated":
    case "stream.deleted":
    case "stream.points":
    case "stream.items":
    case "task.updated":
    case "task.deleted":
    case "review.updated":
    case "project.updated":
    case "project.removed":
    case "notification.created":
    case "inbox.changed":
    case "attention.changed":
    case "banner.show":
    case "banner.clear":
    case "plugins.updated":
    case "brains.updated":
    case "agents.updated":
    case "favorites.updated":
    case "skills.updated":
    case "settings.updated":
    case "connections.updated":
    case "machine.updated":
    case "machine.setup":
    case "machine.spend":
    case "cluster.updated":
    case "replica.synced":
    case "machines.activity":
    case "device.updated":
    case "devices.network":
    case "invite.used":
    case "remote.updated":
    case "plugin.event":
    case "secret.request":
    case "agent_draft.updated":
    case "brain.login":
      return { type: name, data: payload } as UiEvent;
    case "vault.state":
      return { type: "vault.state", data: payload } as UiEvent;
    // The voice overlay reads `status`; `data` keeps the other events' shape.
    case "speech.status":
      return { type: "speech.status", status: payload, data: payload };
    default:
      return null;
  }
}
