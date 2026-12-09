// Reviews the person checks (a gate's page, a task's end): per task, kept current by review.updated so every device
// shows the same marks. Evidence is read when the page opens it and kept: a review's references never change (marks do,
// and they need no new read); a new round is a new review.

import type { EvidenceContent, Review, Task } from "@piomio/shared";
import { api } from "../lib/api";
import { createStore } from "../lib/store";

export const reviewsByTask = createStore<Record<string, Review[]>>({});

const put = (r: Review) =>
  reviewsByTask.set((all) => {
    const list = all[r.taskId] ?? [];
    const i = list.findIndex((x) => x.id === r.id);
    return { ...all, [r.taskId]: i < 0 ? [...list, r] : list.map((x, k) => (k === i ? r : x)) };
  });

export async function loadReviews(taskId: string): Promise<Review[]> {
  const list = await api.get<Review[]>(`/api/tasks/${encodeURIComponent(taskId)}/reviews`);
  reviewsByTask.set((all) => ({ ...all, [taskId]: list }));
  return list;
}

export async function markItem(reviewId: string, itemId: string, m: { ok?: boolean | null; comment?: string | null }): Promise<Review> {
  const r = await api.patch<Review>(`/api/reviews/${encodeURIComponent(reviewId)}/items/${encodeURIComponent(itemId)}`, m);
  put(r);
  return r;
}

export function acceptReview(reviewId: string, note?: string): Promise<Task> {
  return api.post<Task>(`/api/reviews/${encodeURIComponent(reviewId)}/accept`, note?.trim() ? { note } : {});
}

export function sendBackReview(reviewId: string, note?: string): Promise<Task> {
  return api.post<Task>(`/api/reviews/${encodeURIComponent(reviewId)}/send-back`, note?.trim() ? { note } : {});
}

const cache = new Map<string, Promise<EvidenceContent>>();

export function evidence(reviewId: string, itemId: string, n: number): Promise<EvidenceContent> {
  const key = `${reviewId}\u0000${itemId}\u0000${n}`;
  let p = cache.get(key);
  if (!p) {
    p = api.get<EvidenceContent>(`/api/reviews/${encodeURIComponent(reviewId)}/evidence/${encodeURIComponent(itemId)}/${n}`);
    p.catch(() => cache.delete(key));
    cache.set(key, p);
  }
  return p;
}

export function onReviewEvent(r: Review): void {
  put(r);
}

export async function getReview(id: string): Promise<Review> {
  const r = await api.get<Review>(`/api/reviews/${encodeURIComponent(id)}`);
  put(r);
  return r;
}

/** A review as the store has it now (kept current by review.updated). */
export function findReview(all: Record<string, Review[]>, id: string): Review | undefined {
  for (const list of Object.values(all)) {
    const r = list.find((x) => x.id === id);
    if (r) return r;
  }
  return undefined;
}

/** Accept all: ticks every item not yet accepted, then accepts the review. */
export async function acceptAll(reviewId: string, note?: string): Promise<Task> {
  const r = findReview(reviewsByTask.get(), reviewId) ?? (await getReview(reviewId));
  for (const it of r.items) if (!it.ok) await markItem(r.id, it.id, { ok: true });
  return acceptReview(r.id, note);
}

/** Where a review opens: the task's page on its Review tab. */
export function reviewHref(projectId: string, taskId: string, reviewId?: string): string {
  return `/projects/${encodeURIComponent(projectId)}/${encodeURIComponent(taskId)}/review${reviewId ? `/${encodeURIComponent(reviewId)}` : ""}`;
}
