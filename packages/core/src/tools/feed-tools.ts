// The tools agents use with the user's channels (feeds.ts): any agent reads them and makes one when the user wants
// regular news; the editor, in a channel's run, posts, keeps its sources and may rename it. When the person asks, an
// agent pins a channel to the top of their list, puts it in the archive or brings it back, or deletes it (always after
// their yes on a card), the same as the channel's menu in the UI.
import type { Feed, MessagePart, NewsItem, ToolCallContext, ToolDescriptor, ToolResult } from "@piomio/shared";
import type { ToolRegistry } from "./registry.ts";
import type { Store } from "../store.ts";
import type { AgentRegistry } from "../agents.ts";
import type { Feeds } from "../feeds.ts";
import { agentName } from "../agents.ts";
import type { ApprovalService } from "../approvals.ts";
import { hubLocale, t } from "../i18n.ts";

export interface FeedToolDeps {
  registry: ToolRegistry;
  feeds: Feeds;
  store: Store;
  agents: AgentRegistry;
  timezone: () => string;
  /** Add a card to the reply the agent is writing (SessionRunner.attachPart). */
  attachPart: (conversationId: string, part: MessagePart) => void;
  /** Hub.archiveFeed / deleteFeed, as the agent; `fromChat` when asked for in the channel's own settings chat. */
  archive: (id: string, archived: boolean) => Feed;
  /** Hub.pinFeed, as the agent. */
  pin: (id: string, pinned: boolean) => Feed;
  remove: (id: string, opts: { fromChat?: boolean }) => void;
  approvals: ApprovalService;
  /** How long a tool waits for the person's answer on its card. */
  approvalWaitMs: () => number;
}

const MAX_NEWS = 12;

const text = (t: string, isError = false): ToolResult => ({ content: [{ type: "text", text: t }], ...(isError ? { isError: true } : {}) });

const SCHEDULE = {
  times: { type: "array", items: { type: "string" }, description: 'Local "HH:MM" times to gather it, e.g. ["08:00", "19:00"] (default: morning and evening)' },
  weekdays: { type: "array", items: { type: "integer", minimum: 0, maximum: 6 }, description: "Days to gather it, 0 = Sunday … 6 = Saturday (default: every day)" },
};

export function registerFeedTools(d: FeedToolDeps): void {
  const reg = (spec: Omit<ToolDescriptor, "owner">, fn: (input: any, ctx: any) => Promise<ToolResult> | ToolResult) =>
    d.registry.register({ ...spec, owner: "core" }, async (input, ctx) => fn(input ?? {}, ctx));
  const name = (id: string) => {
    const a = d.agents.get(id);
    return a ? agentName(a, hubLocale()) : id;
  };
  const when = (iso: string) => new Intl.DateTimeFormat("en-GB", { timeZone: d.timezone(), dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));
  /** The channel named in `feed`, or the one this run gathers. */
  /** The channel named in `feed`, or the one this run gathers, or the one whose settings chat this is. */
  const which = (key: unknown, ctx: { taskId?: string; conversationId?: string }): Feed | string => {
    if (typeof key === "string" && key.trim()) return d.feeds.find(key) ?? `No channel "${key}". See feed_list.`;
    const own = ctx.taskId ? d.store.getTask(ctx.taskId)?.feedId : undefined;
    const chat = !own && ctx.conversationId ? d.feeds.list().find((f) => f.chatId === ctx.conversationId) : undefined;
    return (own && d.feeds.get(own)) || chat || "Say which channel (feed: its id or name). See feed_list.";
  };
  const describe = (f: Feed) =>
    `- ${f.id} “${f.title}”, edited by ${name(f.agentId)}: ${f.times.join(", ")}${f.weekdays.length ? ` on days ${f.weekdays.join(",")}` : " daily"}${f.archived ? " (in the archive)" : f.enabled ? "" : " (paused)"}${f.pinned !== undefined && !f.archived ? " (pinned)" : ""}` +
    `${f.runningTaskId ? ", gathering now" : ""}; ${f.unread} unread${f.lastPost ? `, last post ${when(f.lastPost.createdAt)} “${f.lastPost.title}”` : ", no posts yet"}\n  About: ${f.brief}`;

  reg(
    {
      name: "feed_list",
      description: "The user's channels: news on topics they chose, which agents of the team gather on a schedule. Who edits each, when, what is unread.",
      effect: "read",
      inputSchema: { type: "object", properties: {} },
    },
    () => {
      const list = d.feeds.list();
      return text(list.length ? list.map(describe).join("\n") : "The user has no channels yet. Make one with feed_create when they want regular news on something.");
    },
  );

  reg(
    {
      name: "feed_read",
      description: "The latest posts of one of the user's channels, newest first, with their ids: to answer about the news, sum up the day (show_news shows chosen posts as cards), or use them in your work.",
      effect: "read",
      inputSchema: {
        type: "object",
        properties: { feed: { type: "string", description: "The channel's id or name" }, limit: { type: "integer", minimum: 1, maximum: 50, description: "Posts (default 10)" } },
        required: ["feed"],
      },
    },
    (i, ctx) => {
      const f = which(i.feed, ctx);
      if (typeof f === "string") return text(f, true);
      const posts = d.feeds.posts(f.id, { limit: Math.min(Number(i.limit) || 10, 50) });
      if (!posts.length) return text(`“${f.title}” has no posts yet.`);
      return text(posts.map((p) => `- [${p.id}] ${when(p.createdAt)} “${p.title}”${p.source ? ` (${p.source})` : ""}${p.url ? ` ${p.url}` : ""}\n  ${p.text.replace(/\s+/g, " ")}`).join("\n"));
    },
  );

  reg(
    {
      name: "feed_create",
      description:
        "Make a channel for the user: news on a topic they describe, gathered on a schedule by an agent of the team (its editor) from whatever fits: RSS, the web, a browser, scripts, plugins. " +
        "Its first run starts at once. Use the user's own words for what they want, with what to leave out.",
      effect: "local-write",
      inputSchema: {
        type: "object",
        properties: {
          brief: { type: "string", description: "What the channel is about, in the user's words: topics, what matters, what to skip, tone" },
          title: { type: "string", description: "A short name, 1–4 words (default: from the brief)" },
          agent: { type: "string", description: "The editor's agent id (default: the hub's default agent). See task_agents." },
          ...SCHEDULE,
        },
        required: ["brief"],
      },
    },
    (i, ctx) => {
      try {
        // Made in a "New channel" chat: that chat becomes the channel's, where its settings are talked over.
        const conv = d.store.getConversation(ctx.conversationId);
        const setup = conv?.kind === "setup" && conv.purpose === "feed" && !conv.entity ? conv : undefined;
        const f = d.feeds.create({ brief: i.brief, title: i.title, agentId: i.agent, times: i.times, weekdays: i.weekdays }, setup ? { chatId: setup.id } : {});
        d.attachPart(ctx.conversationId, { type: "feed", feedId: f.id });
        if (setup) d.store.setEntity(setup.id, f.id);
        return text(`Channel ${f.id} “${f.title}” made, edited by ${name(f.agentId)}, gathered at ${f.times.join(", ")}. Its first run has started. The user sees its card with buttons under your reply and the channel in the Channels tab.`);
      } catch (e) {
        return text((e as Error).message, true);
      }
    },
  );

  reg(
    {
      name: "feed_update",
      description:
        "Change one of the user's channels: its name, what it is about, its editor, when it is gathered, or pause it. When the user asks, `pinned: true` puts it among their favorites, the tiles on top of the side column " +
        "(after the ones already there), and `pinned: false` takes it out. In a channel's run, without `feed` it is that channel.",
      effect: "local-write",
      inputSchema: {
        type: "object",
        properties: {
          feed: { type: "string", description: "The channel's id or name" },
          title: { type: "string" },
          brief: { type: "string" },
          agent: { type: "string", description: "The new editor's agent id" },
          enabled: { type: "boolean", description: "false pauses it" },
          pinned: { type: "boolean", description: "true puts it among the person's favorites (the tiles on top of the side column), false takes it out: only when they ask" },
          ...SCHEDULE,
        },
      },
    },
    (i, ctx) => {
      const f = which(i.feed, ctx);
      if (typeof f === "string") return text(f, true);
      const ownRun = !!ctx.taskId && d.store.getTask(ctx.taskId)?.feedId === f.id;
      const pin: boolean | undefined = typeof i.pinned === "boolean" ? i.pinned : undefined;
      // Where a channel stands in the person's list is theirs to say, in a chat: its own run does not move it.
      if (pin !== undefined && ownRun) return text("A channel's run does not pin or unpin it: that is done when the user asks in a chat.", true);
      const settings = { title: i.title, brief: i.brief, agentId: i.agent, times: i.times, weekdays: i.weekdays, enabled: i.enabled };
      const other = Object.values(settings).some((v) => v !== undefined);
      try {
        let n = other || pin === undefined ? d.feeds.update(f.id, settings) : f;
        if (pin !== undefined) n = d.pin(f.id, pin);
        // In a conversation with the person (not inside the channel's own run), its card shows the change.
        if (!ownRun && (other || pin === undefined)) d.attachPart(ctx.conversationId, { type: "feed", feedId: f.id });
        const pinned = pin === undefined ? "" : pin ? "pinned to the top of the Channels list" : "no longer pinned";
        return text(!pinned ? `Channel “${n.title}” updated.` : other ? `Channel “${n.title}” updated; it is ${pinned}.` : `Channel “${n.title}” (${n.id}) is ${pinned}.`);
      } catch (e) {
        return text((e as Error).message, true);
      }
    },
  );

  reg(
    {
      name: "feed_show",
      description: "Show the person a channel's card in the chat: its state and buttons (open it, gather now, how often, pause, delete). Use it when they want to see or set up a channel.",
      effect: "read",
      availability: "interactive",
      inputSchema: { type: "object", properties: { feed: { type: "string", description: "The channel's id or name" } }, required: ["feed"] },
    },
    (i, ctx) => {
      const f = which(i.feed, ctx);
      if (typeof f === "string") return text(f, true);
      d.attachPart(ctx.conversationId, { type: "feed", feedId: f.id });
      return text(`The person sees the card of “${f.title}” under your reply. ${describe(f)}`);
    },
  );

  reg(
    {
      name: "feed_sources",
      description: 'Save the list of what a channel is gathered from, one line each ("rss <url>", "page <url>", "search <query>", "script <file>", "tool <name> …"): the next runs start from it. In a channel\'s run, without `feed` it is that channel.',
      effect: "local-write",
      inputSchema: {
        type: "object",
        properties: { feed: { type: "string" }, sources: { type: "array", items: { type: "string" }, maxItems: 50 } },
        required: ["sources"],
      },
    },
    (i, ctx) => {
      const f = which(i.feed, ctx);
      if (typeof f === "string") return text(f, true);
      const n = d.feeds.setSources(f.id, i.sources);
      return text(`Sources of “${n.title}” saved (${n.sources.length}).`);
    },
  );

  reg(
    {
      name: "feed_post",
      description:
        "Publish one news item in a channel: a short title, the gist itself (the key facts and numbers, what changed and why it matters, so the person need not open the link; markdown, a few bullets are fine; never a teaser), the link, the source's name and the item's picture. " +
        "The hub refuses what the channel already has. In a channel's run, without `feed` it is that channel.",
      effect: "local-write",
      inputSchema: {
        type: "object",
        properties: {
          feed: { type: "string" },
          title: { type: "string", description: "≤ 200 chars" },
          text: { type: "string", description: "The gist, ≤ 2000 chars" },
          url: { type: "string", description: "The item's own page" },
          source: { type: "string", description: "Where it comes from: the site's or the feed's name" },
          image: { type: "string", description: "The item's own picture, http(s): the page's Picture from web_fetch (og:image) or the feed's. Add it whenever there is one." },
        },
        required: ["title", "text"],
      },
    },
    (i, ctx) => {
      const f = which(i.feed, ctx);
      if (typeof f === "string") return text(f, true);
      const r = d.feeds.post(f.id, i);
      return "error" in r ? text(r.error, true) : text(`Posted in “${f.title}”.`);
    },
  );

  reg(
    {
      name: "show_news",
      description:
        "Show the user news as cards in the chat: posts of their channels (ids from feed_read) or items you found yourself (title, a line or two, link, source, picture). " +
        "Use it when you tell them the news; around it write only what ties the items together, not the items again.",
      effect: "read",
      inputSchema: {
        type: "object",
        properties: {
          title: { type: "string", description: "Above the cards, e.g. “Morning news” (≤ 80 chars)" },
          feed: { type: "string", description: "The channel the posts are from: the cards link to it" },
          posts: { type: "array", items: { type: "string" }, maxItems: MAX_NEWS, description: "Post ids from feed_read" },
          items: {
            type: "array",
            maxItems: MAX_NEWS,
            items: {
              type: "object",
              properties: { title: { type: "string" }, text: { type: "string" }, url: { type: "string" }, source: { type: "string" }, image: { type: "string" } },
              required: ["title"],
            },
          },
        },
      },
    },
    (i, ctx) => {
      const clip = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.replace(/\s+/g, " ").trim().slice(0, max) : undefined);
      const web = (v: unknown) => (typeof v === "string" && /^https?:\/\/\S+$/i.test(v.trim()) ? v.trim() : undefined);
      const posts = d.feeds.postsById(Array.isArray(i.posts) ? i.posts.map(String) : []);
      const items: NewsItem[] = posts.map((p) => ({ title: p.title, text: p.text, ...(p.url ? { url: p.url } : {}), ...(p.source ? { source: p.source } : {}), ...(p.image ? { image: p.image } : {}), at: p.createdAt }));
      for (const raw of Array.isArray(i.items) ? i.items : []) {
        const x = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
        const title = clip(x.title, 200);
        if (!title) continue;
        const [text, url, source, image] = [clip(x.text, 600), web(x.url), clip(x.source, 100), web(x.image)];
        items.push({ title, ...(text ? { text } : {}), ...(url ? { url } : {}), ...(source ? { source } : {}), ...(image ? { image } : {}) });
      }
      if (!items.length) return text("Nothing to show: give post ids from feed_read or items with a title.", true);
      const feed = typeof i.feed === "string" && i.feed.trim() ? d.feeds.find(i.feed) : posts[0] ? d.feeds.get(posts[0].feedId) : undefined;
      const title = clip(i.title, 80);
      d.attachPart(ctx.conversationId, { type: "news", ...(title ? { title } : {}), ...(feed ? { feedId: feed.id } : {}), items: items.slice(0, MAX_NEWS) });
      return text(`The user now sees ${Math.min(items.length, MAX_NEWS)} news cards in the chat. Do not repeat them as text.`);
    },
  );

  reg(
    {
      name: "feed_run",
      description: "Gather one of the user's channels now, outside its schedule (when they ask for fresh news).",
      effect: "local-write",
      inputSchema: { type: "object", properties: { feed: { type: "string", description: "The channel's id or name" } }, required: ["feed"] },
    },
    (i, ctx) => {
      const f = which(i.feed, ctx);
      if (typeof f === "string") return text(f, true);
      try {
        const task = d.feeds.run(f.id);
        return text(`“${f.title}” is being gathered (task ${task.id}); its posts appear in the channel.`);
      } catch (e) {
        return text((e as Error).message, true);
      }
    },
  );
  reg(
    {
      name: "feed_archive",
      description:
        "Put one of the user's channels in the archive when they ask (archived: true), or bring it back (archived: false). In the archive it is out of their Channels list " +
        "(it waits under Archive at the end), it is never gathered and its run in progress stops; its posts and settings stay. Without `feed`, in a channel's settings chat, it is that channel.",
      effect: "local-write",
      askWhenTainted: true,
      inputSchema: {
        type: "object",
        properties: { feed: { type: "string", description: "The channel's id or name" }, archived: { type: "boolean" } },
        required: ["archived"],
      },
    },
    (i, ctx: ToolCallContext) => {
      const f = which(i.feed, ctx);
      if (typeof f === "string") return text(f, true);
      const archived = i.archived !== false;
      try {
        d.archive(f.id, archived);
      } catch (e) {
        return text((e as Error).message, true);
      }
      return text(archived ? `“${f.title}” (${f.id}) is in the archive: it is not gathered until it comes back.` : `“${f.title}” (${f.id}) is back in the Channels list and is gathered on its schedule again.`);
    },
  );

  reg(
    {
      name: "feed_delete",
      description:
        "Delete one of the user's channels for good when they ask: its posts, its runs and its settings chat go with it (to keep them, feed_archive instead). " +
        "The user always confirms on a card, whatever their rules say. Without `feed`, in a channel's settings chat, it is that channel: the chat goes once your reply ends.",
      effect: "local-write",
      inputSchema: { type: "object", properties: { feed: { type: "string", description: "The channel's id or name" } } },
    },
    async (i, ctx: ToolCallContext) => {
      if (ctx.background) return text("Deleting a channel needs the user's yes in a chat with them, not background work.", true);
      const f = which(i.feed, ctx);
      if (typeof f === "string") return text(f, true);
      // Never on a rule or the person's words in passing: a deleted channel does not come back, so they confirm each time.
      if (!ctx.approved) {
        const approval = d.approvals.create({
          sessionId: ctx.sessionId,
          conversationId: ctx.conversationId,
          taskId: ctx.taskId,
          agentId: ctx.agentId,
          tool: "feed_delete",
          input: i,
          summary: t("feed.deleteCard", { title: f.title }),
          effect: "external",
          tainted: ctx.tainted,
        });
        const outcome = await d.approvals.wait(approval.id, d.approvalWaitMs());
        if (outcome === "timeout") {
          try {
            d.approvals.resolve(approval.id, "deny", { via: "timeout" });
          } catch {
            /* already answered */
          }
          return text("The user did not answer the card in time: nothing was deleted.", true);
        }
        if (outcome !== "approved") return text("The user declined: nothing was deleted.", true);
        d.approvals.markExecuted(approval.id, text(`Channel ${f.id} deleted.`));
      }
      const here = f.chatId === ctx.conversationId;
      try {
        d.remove(f.id, { fromChat: here });
      } catch (e) {
        return text((e as Error).message, true);
      }
      return text(here ? `Channel “${f.title}” deleted; this chat goes once your reply ends.` : `Channel “${f.title}” (${f.id}) deleted.`);
    },
  );
}
