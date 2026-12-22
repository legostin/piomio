// What the person did with group chats: put in the archive (out of the Groups list, nobody writes there until they
// come back) and pinned to the top of the list. Kept in the settings table (key "groups"), which every replica of a
// cluster shares, like what agents-state.ts keeps for agents.

const KEY = "groups";

export class GroupsStateStore {
  private settings: { getKey<T>(key: string, fallback: T): T; setKey(key: string, value: unknown): void };

  constructor(settings: GroupsStateStore["settings"]) {
    this.settings = settings;
  }

  private list(name: "archived" | "pinned"): string[] {
    const v = this.settings.getKey<{ archived?: unknown; pinned?: unknown }>(KEY, {})[name];
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  }

  private save(next: { archived?: string[]; pinned?: string[] }): void {
    this.settings.setKey(KEY, { archived: next.archived ?? this.archived(), pinned: next.pinned ?? this.pinned() });
  }

  /** The archived group chats' conversation ids, in the order they were archived. */
  archived(): string[] {
    return this.list("archived");
  }

  isArchived(conversationId: string): boolean {
    return this.archived().includes(conversationId);
  }

  /** Into the archive or back out of it. */
  set(conversationId: string, archived: boolean): void {
    const rest = this.archived().filter((x) => x !== conversationId);
    this.save({ archived: archived ? [...rest, conversationId] : rest });
  }

  /** The pinned group chats' conversation ids, in the order they were pinned. */
  pinned(): string[] {
    return this.list("pinned");
  }

  /** Pins the group (after the ones pinned before it; one already pinned keeps its place) or unpins it. */
  pin(conversationId: string, pinned: boolean): void {
    const now = this.pinned();
    if (pinned === now.includes(conversationId)) return;
    this.save({ pinned: pinned ? [...now, conversationId] : now.filter((x) => x !== conversationId) });
  }

  /** The pinned, as a whole and in this order: the favorites were put in another order (favorites.ts). */
  setPinned(ids: string[]): void {
    this.save({ pinned: [...new Set(ids)] });
  }

  /** The group was deleted: it is in no list any more. */
  forget(conversationId: string): void {
    const drop = (l: string[]) => l.filter((x) => x !== conversationId);
    this.save({ archived: drop(this.archived()), pinned: drop(this.pinned()) });
  }
}
