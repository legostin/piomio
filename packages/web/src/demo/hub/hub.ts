// The demo hub: a hub's state (the world) behind the API and the realtime socket the web UI talks to, all in this
// page. Routes answer from the world (routes.ts); the chapter scripts change it through the methods here, which push the
// same events a real hub would.

import type { Approval, AttentionItem, AvatarColor, Conversation, Favorite, FavoriteKind, FavoritePins, Feed, FeedPost, GroupChat, IntegrationView, Message, MessagePart, SearchHit, SearchView, SecretRequest, TeamMember, UiEvent } from "@piomio/shared";
import { pinsAmong, reconcileFavorites, seedFavorites, withFavorite, withoutFavorite } from "@piomio/shared/favorites";
import type { ApiPeer } from "../shims";
import { iso, type World } from "../world";
import { DemoFlows } from "./flows";
import { Router } from "./router";
import type { DemoSocket, SocketPeer } from "./socket";

type Listener<T> = (v: T) => void;

/** A message's own words, its text parts joined by `glue`. */
function textOf(m: Message, glue: string): string {
  return m.parts
    .filter((p): p is Extract<MessagePart, { type: "text" }> => p.type === "text")
    .map((p) => p.text)
    .join(glue);
}

/** The plain words of a message for a preview line, as the hub's team list shows it. */
function previewText(m: Message): string {
  const text = textOf(m, " ")
    .replace(/[*_`#>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > 140 ? `${text.slice(0, 139)}…` : text;
}

export class DemoHub implements ApiPeer, SocketPeer {
  world: World;
  readonly router: Router;
  private sockets = new Set<DemoSocket>();
  /** The project tasks' runs: the person's say on them, and what the hub does next. */
  readonly flows: DemoFlows;
  private posted: Array<Listener<Message>> = [];
  private pluginListeners: Array<(pluginId: string, payload: any) => void> = [];

  constructor(world: World, onUnknown?: (method: string, path: string) => void) {
    this.world = world;
    this.router = new Router(onUnknown);
    this.flows = new DemoFlows(this);
  }

  // ----- transport -----

  handle(method: string, url: URL, body: unknown): Promise<{ status: number; body: unknown }> {
    return this.router.handle(method, url, body);
  }

  connect(s: DemoSocket): void {
    this.sockets.add(s);
  }

  disconnect(s: DemoSocket): void {
    this.sockets.delete(s);
  }

  received(_s: DemoSocket, data: string): void {
    try {
      const msg = JSON.parse(data) as { type?: string; pluginId?: string; payload?: unknown };
      if (msg.type === "plugin.message" && msg.pluginId) for (const l of this.pluginListeners) l(msg.pluginId, msg.payload);
    } catch {
      /* not ours */
    }
  }

  emit(e: UiEvent): void {
    const data = JSON.stringify(e);
    for (const s of this.sockets) s.deliver(data);
  }

  onPluginMessage(cb: (pluginId: string, payload: any) => void): () => void {
    this.pluginListeners.push(cb);
    return () => (this.pluginListeners = this.pluginListeners.filter((x) => x !== cb));
  }

  pluginEvent(pluginId: string, channel: string, payload: unknown): void {
    this.emit({ type: "plugin.event", data: { pluginId, channel, payload } });
  }

  // ----- conversations and messages -----

  conversation(id: string): Conversation | undefined {
    return this.world.conversations.find((c) => c.id === id);
  }

  messagesOf(id: string): Message[] {
    return (this.world.messages[id] ??= []);
  }

  findMessage(id: string): Message | undefined {
    for (const list of Object.values(this.world.messages)) {
      const m = list.find((x) => x.id === id);
      if (m) return m;
    }
    return undefined;
  }

  addMessage(m: Message): Message {
    this.messagesOf(m.conversationId).push(m);
    this.emit({ type: "message.created", data: m });
    this.touch(m.conversationId, m.createdAt);
    return m;
  }

  updateMessage(id: string, fn: (m: Message) => Message): Message | undefined {
    const m = this.findMessage(id);
    if (!m) return undefined;
    const list = this.messagesOf(m.conversationId);
    const next = fn(m);
    list[list.indexOf(m)] = next;
    this.emit({ type: "message.updated", data: next });
    this.changed(m.conversationId);
    return next;
  }

  /** Streamed text: extends the message's last text part (or starts one), as the hub's runner does. */
  delta(id: string, text: string): void {
    const m = this.findMessage(id);
    if (!m) return;
    const last = m.parts.at(-1);
    if (last?.type === "text") last.text += text;
    else m.parts.push({ type: "text", text });
    this.emit({ type: "message.delta", data: { id, conversationId: m.conversationId, delta: text } });
  }

  setRunning(conversationId: string, running: boolean): void {
    if (running) this.world.running.add(conversationId);
    else this.world.running.delete(conversationId);
    this.changed(conversationId);
  }

  /** The person's message as POSTed by the composer (or a quick reply): stored, pushed, and handed to the script. */
  userMessage(conversationId: string, text: string): Message {
    const m: Message = { id: `msg_${crypto.randomUUID().slice(0, 12)}`, conversationId, role: "user", parts: [{ type: "text", text }], status: "complete", channel: "web", createdAt: iso() };
    this.addMessage(m);
    this.markRead(conversationId, m.createdAt);
    // Their words answer the question a turn is held on in this chat.
    if (this.questions.delete(conversationId)) this.attentionChanged();
    const waiting = this.posted;
    this.posted = [];
    for (const l of waiting) l(m);
    return m;
  }

  /** The next message the person sends (the script waits for its own typing to arrive). */
  nextUserMessage(): Promise<Message> {
    return new Promise((resolve) => this.posted.push(resolve));
  }

  markRead(conversationId: string, at: string): void {
    const prev = this.world.readAt[conversationId];
    if (!prev || prev < at) this.world.readAt[conversationId] = at;
    this.changed(conversationId);
  }

  touch(conversationId: string, at: string): void {
    const c = this.conversation(conversationId);
    if (c && c.updatedAt < at) {
      c.updatedAt = at;
      this.emit({ type: "conversation.updated", data: c });
    }
    this.changed(conversationId);
  }

  // ----- approvals -----

  private approvalWaiters = new Map<string, Listener<{ status: "approved" | "denied"; remember: boolean }>>();

  /** An action that waits for the person: the card in its message and the count in the top bar. */
  raiseApproval(a: Approval): void {
    this.world.approvals.push(a);
    this.emit({ type: "approval.pending", data: { count: this.world.approvals.filter((x) => x.status === "pending").length } });
    this.attentionChanged();
  }

  waitApproval(id: string): Promise<{ status: "approved" | "denied"; remember: boolean }> {
    const a = this.world.approvals.find((x) => x.id === id);
    if (a && a.status !== "pending") return Promise.resolve({ status: a.status === "denied" ? "denied" : "approved", remember: false });
    return new Promise((resolve) => this.approvalWaiters.set(id, resolve));
  }

  resolveApproval(id: string, status: "approved" | "denied", remember: boolean): void {
    const a = this.world.approvals.find((x) => x.id === id);
    if (!a || a.status !== "pending") return;
    a.status = status;
    a.resolvedAt = iso();
    a.resolvedVia = "web";
    for (const list of Object.values(this.world.messages))
      for (const m of list)
        if (m.parts.some((p) => p.type === "approval" && p.approvalId === id))
          this.updateMessage(m.id, (x) => ({ ...x, parts: x.parts.map((p) => (p.type === "approval" && p.approvalId === id ? { ...p, status } : p)) }));
    this.emit({ type: "approval.pending", data: { count: this.world.approvals.filter((x) => x.status === "pending").length } });
    this.attentionChanged();
    const w = this.approvalWaiters.get(id);
    this.approvalWaiters.delete(id);
    w?.({ status, remember });
  }

  // ----- what waits for the person, and search -----

  /** The questions a turn is held on, by chat: the message that asked, and when. */
  private questions = new Map<string, { messageId: string; askedAt: string }>();

  /**
   * A turn is held on this message's question until the person answers (a quick reply, or their own words in its
   * chat): it is on the waiting list meanwhile. Only a chapter that says so holds one: the quick replies of the other
   * stories wait for nobody.
   */
  holdQuestion(messageId: string): void {
    const m = this.findMessage(messageId);
    if (!m) return;
    this.questions.set(m.conversationId, { messageId, askedAt: iso() });
    this.attentionChanged();
  }

  /** Where the UI shows a conversation, as the hub's attention list and search name it. */
  private pathOf(c: Conversation): string {
    const p = this.world.projects;
    if (c.kind === "task" && c.taskId && p.tasks.some((t) => t.id === c.taskId)) return `/projects/${encodeURIComponent(p.project.id)}/${encodeURIComponent(c.taskId)}`;
    if (c.kind === "task" && c.taskId) return `/tasks/${c.taskId}`;
    return c.kind === "main" ? `/agent/${encodeURIComponent(c.agentId)}` : `/chat/${c.id}`;
  }

  /** "Done" on a question: it leaves the list with no answer, and its buttons stay. */
  putAway(messageId: string): void {
    for (const [conversationId, q] of this.questions) if (q.messageId === messageId) this.questions.delete(conversationId);
    this.attentionChanged();
  }

  /**
   * GET /api/attention: the approval cards, the questions a turn is held on (holdQuestion) and the secrets that
   * wait, the oldest first. A quick reply left unanswered in the other stories is not on it (no turn is held on one
   * there), and neither are the project's own tasks, which would stand in the corner of every chapter: only the
   * tasks a chapter plays are (flows.attention).
   */
  attention(): AttentionItem[] {
    return this.waits().filter((i) => !this.putOffUntil.has(i.id));
  }

  /** Put off with "Later": the item's id → until when. No clock runs in the demo: it is back on "Bring back". */
  private putOffUntil = new Map<string, string>();

  /** What was put off, for the line under the list. */
  later(): Array<{ item: AttentionItem; until: string }> {
    return this.waits().flatMap((item) => (this.putOffUntil.has(item.id) ? [{ item, until: this.putOffUntil.get(item.id)! }] : []));
  }

  /** "Later": out of the list (and the floating card) until brought back. Undefined when it does not wait. */
  putOff(id: string): string | undefined {
    if (!this.attention().some((i) => i.id === id)) return undefined;
    const until = new Date(Date.now() + 60 * 60_000).toISOString();
    this.putOffUntil.set(id, until);
    this.attentionChanged();
    return until;
  }

  bringBack(): boolean {
    const any = this.putOffUntil.size > 0;
    this.putOffUntil.clear();
    if (any) this.attentionChanged();
    return any;
  }

  private waits(): AttentionItem[] {
    const out: AttentionItem[] = [];
    for (const a of this.world.approvals) {
      // A project task's card (its delivery asks): its chat is the project's.
      const c = a.status === "pending" ? (this.conversation(a.conversationId) ?? this.world.projects.conversations.find((x) => x.id === a.conversationId)) : undefined;
      if (!c) continue;
      out.push({
        id: `approval:${a.id}`,
        kind: "approval",
        agentId: a.agentId,
        conversationId: c.id,
        title: a.summary,
        ...(a.ask?.reason ? { body: a.ask.reason } : {}),
        createdAt: a.createdAt,
        path: this.pathOf(c),
        approval: { id: a.id, ...(a.ask ? { ask: a.ask } : {}), ...(a.tainted ? { tainted: true } : {}) },
      });
    }
    for (const [conversationId, q] of this.questions) {
      const c = this.conversation(conversationId);
      const m = this.findMessage(q.messageId);
      if (!c || !m) continue;
      // The first line of the question as its title, the rest as its body, as the hub cuts it.
      const [title = "", ...rest] = textOf(m, "\n").replace(/[*_`]/g, "").trim().split(/\n+/);
      const body = rest.join("\n").trim();
      const choices = m.parts.find((p) => p.type === "choices");
      out.push({
        id: `question:${m.id}`,
        kind: "question",
        agentId: c.agentId,
        conversationId,
        messageId: m.id,
        title: title.replace(/^[#>\s]+/, "").trim(),
        ...(body ? { body } : {}),
        createdAt: q.askedAt,
        path: this.pathOf(c),
        ...(choices?.type === "choices" && choices.options.length ? { options: choices.options } : {}),
        reply: true,
      });
    }
    for (const r of this.world.secretRequests) {
      const c = r.status === "pending" && r.conversationId ? this.conversation(r.conversationId) : undefined;
      if (!c) continue;
      out.push({ id: `secret:${r.id}`, kind: "secret", agentId: c.agentId, conversationId: c.id, title: r.title, ...(r.hint ? { body: r.hint } : {}), createdAt: r.createdAt, path: this.pathOf(c) });
    }
    out.push(...this.flows.attention());
    return out.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
  }

  /** The list changed (a card came or was answered): the pages read it again. */
  attentionChanged(): void {
    this.emit({ type: "attention.changed", data: { count: this.attention().length } });
  }

  /** GET /api/search: the demo's messages that have the words, as written, the newest first. */
  search(q: string, limit = 30, conversationId?: string): SearchView {
    const words = q.trim().toLowerCase();
    if (!words) return { hits: [], more: false };
    const hits: SearchHit[] = [];
    for (const c of this.world.conversations) {
      if (conversationId && c.id !== conversationId) continue;
      for (const m of this.messagesOf(c.id)) {
        if (m.quiet || m.status === "streaming") continue;
        const text = textOf(m, "\n");
        const at = text.toLowerCase().indexOf(words);
        if (at < 0) continue;
        // The words with some of what is around them, as the hub cuts a snippet.
        const from = Math.max(0, at - 40);
        const snippet = `${from > 0 ? "…" : ""}${text.slice(from, at + words.length + 120).replace(/\s+/g, " ")}`;
        const lower = snippet.toLowerCase();
        const marks: Array<[number, number]> = [];
        for (let i = lower.indexOf(words); i >= 0; i = lower.indexOf(words, i + words.length)) marks.push([i, i + words.length]);
        hits.push({
          messageId: m.id,
          conversationId: c.id,
          role: m.role,
          ...(m.agentId || m.role !== "user" ? { agentId: m.agentId ?? c.agentId } : {}),
          ...(c.taskId ? { taskId: c.taskId } : {}),
          snippet,
          marks,
          createdAt: m.createdAt,
          chat: { kind: c.kind, title: c.title },
          path: this.pathOf(c),
        });
      }
    }
    hits.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
    return { hits: hits.slice(0, limit), more: hits.length > limit };
  }

  // ----- signals the scripts wait for -----

  private signals = new Map<string, Array<Listener<unknown>>>();

  /** Something the visitor's app did (a sign-in started, a secret saved) that a script may be waiting for. */
  signal(name: string, value?: unknown): void {
    const ls = this.signals.get(name) ?? [];
    this.signals.delete(name);
    for (const l of ls) l(value);
  }

  waitSignal<T = unknown>(name: string): Promise<T> {
    return new Promise((resolve) => {
      const ls = this.signals.get(name) ?? [];
      ls.push(resolve as Listener<unknown>);
      this.signals.set(name, ls);
    });
  }

  // ----- integrations, secrets, channels -----

  setIntegration(id: string, patch: Partial<IntegrationView>): void {
    const x = this.world.integrations.find((i) => i.id === id);
    if (!x) return;
    Object.assign(x, patch);
    this.emit({ type: "connections.updated", data: { provider: id } });
  }

  secretRequest(spec: Pick<SecretRequest, "vaultId" | "title" | "hint" | "conversationId">): SecretRequest {
    const r: SecretRequest = { id: `sr_${crypto.randomUUID().slice(0, 10)}`, status: "pending", createdAt: iso(), ...spec };
    this.world.secretRequests.push(r);
    this.emit({ type: "secret.request", data: r });
    this.attentionChanged();
    return r;
  }

  saveSecret(id: string): SecretRequest | undefined {
    const r = this.world.secretRequests.find((x) => x.id === id);
    if (!r || r.status !== "pending") return r;
    r.status = "saved";
    r.exists = true;
    r.resolvedAt = iso();
    this.emit({ type: "secret.request", data: r });
    this.attentionChanged();
    this.signal(`secret:${id}`);
    return r;
  }

  upsertFeed(f: Feed): void {
    const i = this.world.feeds.findIndex((x) => x.id === f.id);
    if (i < 0) this.world.feeds.push(f);
    else this.world.feeds[i] = f;
    this.emit({ type: "feed.updated", data: f });
  }

  /** A channel to the top of the Channels list, after the ones pinned before it, or back among the rest (core/src/feeds.ts pin). */
  pinFeed(id: string, pinned: boolean): Feed | undefined {
    const f = this.world.feeds.find((x) => x.id === id);
    if (!f) return undefined;
    const before = this.world.feeds.filter((x) => x.pinned !== undefined).sort((a, b) => a.pinned! - b.pinned!);
    if (pinned === before.includes(f)) return f;
    this.beginFavorites();
    const after = pinned ? [...before, f] : before.filter((x) => x !== f);
    for (const x of new Set([...before, f])) {
      const at = after.indexOf(x);
      if (at === (x.pinned ?? -1)) continue;
      if (at < 0) delete x.pinned;
      else x.pinned = at;
      this.emit({ type: "feed.updated", data: x });
    }
    this.favoritesChanged();
    return f;
  }

  /** The favorites as the person arranged them; until they change one, the list is what is pinned (core/src/favorites.ts). */
  private kept: Favorite[] | undefined;

  private chatPins(): FavoritePins {
    const feeds = this.world.feeds.filter((x) => x.pinned !== undefined).sort((a, b) => a.pinned! - b.pinned!);
    return { agent: this.pins, group: [], channel: feeds.map((x) => x.id) };
  }

  favorites(): Favorite[] {
    return this.kept ? reconcileFavorites(this.kept, this.chatPins()) : seedFavorites(this.chatPins(), [this.world.defaultAgent]);
  }

  setFavorite(f: { kind: FavoriteKind; ref: string; icon?: string | null; color?: AvatarColor | null; at?: number }): Favorite[] {
    return this.keepFavorites(withFavorite(this.favorites(), f, f.at));
  }

  removeFavorite(f: { kind: string; ref: string }): Favorite[] {
    return this.keepFavorites(withoutFavorite(this.favorites(), f));
  }

  /** The new list, and the chats' pins in its order. */
  private keepFavorites(items: Favorite[]): Favorite[] {
    this.kept = items;
    const agents = pinsAmong(items, "agent");
    const touched = new Set([...this.pins, ...agents]);
    this.pins = agents;
    for (const c of this.world.conversations) if (c.kind === "main" && touched.has(c.agentId)) this.emit({ type: "team.updated", data: this.memberOf(c) });
    const channels = pinsAmong(items, "channel");
    for (const x of this.world.feeds) {
      const at = channels.indexOf(x.id);
      if (at === (x.pinned ?? -1)) continue;
      if (at < 0) delete x.pinned;
      else x.pinned = at;
      this.emit({ type: "feed.updated", data: x });
    }
    this.emit({ type: "favorites.updated", data: items });
    return items;
  }

  /** A first pin with no favorites stands alone (core/src/favorites.ts begin). */
  private beginFavorites(): void {
    if (!this.kept && !this.favorites().length) this.kept = [];
  }

  /** A chat was pinned or unpinned from its own menu: the favorites follow. */
  private favoritesChanged(): void {
    if (this.kept) this.kept = reconcileFavorites(this.kept, this.chatPins());
    this.emit({ type: "favorites.updated", data: this.favorites() });
  }

  post(p: FeedPost): void {
    this.world.posts.push(p);
    const f = this.world.feeds.find((x) => x.id === p.feedId);
    if (f) {
      f.unread += 1;
      f.lastPost = { title: p.title, createdAt: p.createdAt };
      f.updatedAt = p.createdAt;
    }
    this.emit({ type: "feed.post", data: p });
    if (f) this.emit({ type: "feed.updated", data: f });
  }

  // ----- the sidebar's view of the team -----

  private lastMessage(conversationId: string): GroupChat["lastMessage"] {
    const list = this.messagesOf(conversationId);
    for (let i = list.length - 1; i >= 0; i--) {
      const text = previewText(list[i]);
      if (text) return { role: list[i].role, text, createdAt: list[i].createdAt, ...(list[i].agentId ? { agentId: list[i].agentId } : {}) };
    }
    return undefined;
  }

  private unread(conversationId: string): number {
    const since = this.world.readAt[conversationId] ?? "";
    return this.messagesOf(conversationId).filter((m) => m.role !== "user" && m.createdAt > since && m.status !== "streaming").length;
  }

  /** The agents pinned in the side column, in the order pinned. */
  private pins: string[] = [];

  /** "Pin" / "Unpin" in an agent's menu: its tile stands on top, after the ones pinned before it. */
  pinAgent(agentId: string, pinned: boolean): boolean {
    const mains = this.world.conversations.filter((c) => c.kind === "main");
    if (!mains.some((c) => c.agentId === agentId)) return false;
    if (pinned === this.pins.includes(agentId)) return true;
    this.beginFavorites();
    const before = this.pins;
    this.pins = pinned ? [...before, agentId] : before.filter((id) => id !== agentId);
    for (const c of mains) if (before.includes(c.agentId) || c.agentId === agentId) this.emit({ type: "team.updated", data: this.memberOf(c) });
    this.favoritesChanged();
    return true;
  }

  memberOf(c: Conversation): TeamMember {
    const last = this.lastMessage(c.id);
    const pin = this.pins.indexOf(c.agentId);
    return {
      agentId: c.agentId,
      conversationId: c.id,
      ...(last ? { lastMessage: { role: last.role, text: last.text, createdAt: last.createdAt } } : {}),
      lastActivityAt: c.updatedAt,
      running: this.world.running.has(c.id),
      unread: this.unread(c.id),
      ...(pin >= 0 ? { pinned: pin } : {}),
    };
  }

  groupOf(c: Conversation): GroupChat {
    return {
      conversationId: c.id,
      title: c.title,
      members: c.members ?? [c.agentId],
      lastMessage: this.lastMessage(c.id),
      lastActivityAt: c.updatedAt,
      running: this.world.running.has(c.id),
      speaking: [],
      unread: this.unread(c.id),
    };
  }

  team(): TeamMember[] {
    return this.world.conversations.filter((c) => c.kind === "main").map((c) => this.memberOf(c));
  }

  groups(): GroupChat[] {
    return this.world.conversations.filter((c) => c.kind === "group").map((c) => this.groupOf(c));
  }

  private pending = new Set<string>();

  /** The sidebar's line for a dialog, after this tick's events (the message itself arrives first). */
  private changed(conversationId: string): void {
    if (!this.pending.size)
      queueMicrotask(() => {
        const ids = [...this.pending];
        this.pending.clear();
        for (const id of ids) {
          const c = this.conversation(id);
          if (c?.kind === "main") this.emit({ type: "team.updated", data: this.memberOf(c) });
          else if (c?.kind === "group") this.emit({ type: "group.updated", data: this.groupOf(c) });
        }
      });
    this.pending.add(conversationId);
  }
}
