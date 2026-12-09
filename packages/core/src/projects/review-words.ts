// The person's words in a task's chat while a review waits for them: the quick model reads whether they accept the
// work, send it back, or only ask something (the agent answers then, the review stays open). Without a quick model, on
// a timeout or an unclear answer, the words send the work back, as words at any gate always did.

import type { Review } from "@piomio/shared";
import type { QuickModel } from "../bare-ask.ts";

/** How long the quick model may take to read the words. */
export const REVIEW_WORDS_MS = 20_000;

export type WordsMeaning = "accept" | "send_back" | "question";

const SYSTEM = "You read what a person meant. Answer with exactly one word: accept, send_back or question.";

/** The question for the quick model (English: model text). */
export function reviewWordsPrompt(words: string, r: Review): string {
  const items = r.items.map((i) => `- ${i.title}${i.ok ? " (ticked)" : ""}${i.comment ? ` — their comment: ${i.comment}` : ""}`);
  return [
    "A person is checking an agent's work on a review page and wrote this in the task's chat.",
    `The review: ${r.summary.slice(0, 600)}`,
    ...items.slice(0, 30),
    "",
    `Their words: «${words.slice(0, 2000)}»`,
    "",
    "What do they mean? accept: they take the work as it is. send_back: they want something changed or redone. question: they ask something or talk, without deciding.",
    "Answer with exactly one word: accept, send_back or question.",
  ].join("\n");
}

/** One of the three words in the answer (any case, punctuation around it); none or several: unclear. */
export function parseWordsMeaning(text: string): WordsMeaning | undefined {
  const found = new Set((text.toLowerCase().match(/accept|send_back|question/g) ?? []) as WordsMeaning[]);
  return found.size === 1 ? [...found][0] : undefined;
}

/** What the person meant; "send_back" when it cannot be read (no quick model, too slow, unclear). */
export async function readWords(quick: QuickModel | undefined, words: string, r: Review): Promise<WordsMeaning> {
  if (!quick) return "send_back";
  const ac = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => {
      ac.abort();
      resolve(undefined);
    }, REVIEW_WORDS_MS);
  });
  try {
    const a = await Promise.race([quick.ask(reviewWordsPrompt(words, r), { system: SYSTEM, signal: ac.signal }), late]);
    return (a && parseWordsMeaning(a.text)) || "send_back";
  } catch {
    return "send_back";
  } finally {
    clearTimeout(timer);
  }
}
