// Word stems (English and Russian, crude but language-free) and the overlap of two texts' stems: what the memory
// plugin recalls by and what the hub's habits compare requests with.

const STOP = new Set(
  (
    // English
    "the a an and or but if then so of to in on at by for with from about into over after before as is are was were be been " +
    "being have has had do does did yes this that these those it its i me my mine you your yours we our they them their " +
    "he him his she her what which who whom when where why how all any some can could will would should shall may might must " +
    "just very also too more most much many such than there here only own same other each both few out up down off again once " +
    "user user's users please thanks thank ok okay hello hi hey let lets want need like know think tell said say get got make " +
    // Russian
    "и в во что он на я с со как а то все она так его но да ты к у же вы за бы по только ее мне было вот от меня еще о из " +
    "ему теперь когда даже ну вдруг ли если уже или быть был него до вас нибудь опять уж вам ведь там потом себя ей " +
    "может они тут где есть надо ней для мы тебя их чем была сам чтоб без будто чего раз тоже себе под будет ж тогда кто этот " +
    "того потому этого какой совсем ним здесь этом один почти мой тем чтобы нее сейчас были куда зачем всех никогда можно при " +
    "наконец два об другой хоть после над больше тот через эти нас про всего них какая много разве три эту моя впрочем хорошо " +
    "свою этой перед иногда лучше чуть том нельзя такой им более всегда конечно всю между это пользователь пользователя " +
    "пожалуйста спасибо привет давай хочу нужно знаешь скажи"
  ).split(/\s+/),
);

/** Lowercase words (letters and digits) of a text. */
export function words(text: string): string[] {
  return String(text ?? "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

const RU_END = /(иями|ями|ами|ого|его|ому|ему|ыми|ими|ой|ей|ий|ый|ая|яя|ое|ее|ые|ие|ом|ем|ам|ям|ах|ях|ов|ев|ую|юю|ся)$/;
const EN_END = /(ing|ed|es|ly)$/;
const SOFT = /[aeiouyаеиоуыэюяьйs]$/;

/**
 * A crude stem that survives inflection, in both languages: "Казани" / "Казань" / "Казанью" → "казан",
 * "Анне" / "Анна" → "анн", "велосипедом" → "велосипед", "users" → "user". Matching is by word prefix, so a shorter
 * stem still finds longer forms.
 */
export function stem(word: string): string {
  let w = word.toLowerCase().replace(/ё/g, "е");
  if (/^\d+$/.test(w)) return w;
  if (w.length >= 6) w = w.replace(/[а-я]/.test(w) ? RU_END : EN_END, "");
  for (let i = 0; i < 2 && w.length >= 4 && SOFT.test(w); i++) w = w.slice(0, -1);
  return w;
}

/** Words that deny: kept as stems so that "does" and "does not" differ. */
export const NEGATIONS = new Set(["not", "no", "never", "without", "nor", "dont", "doesnt", "didnt", "isnt", "не", "нет", "ни", "никогда", "без"]);

/** Distinct content stems of a text (stop words and very short words dropped; negations kept). */
export function stems(text: string, max = 64): string[] {
  const out = new Set<string>();
  for (const w of words(text)) {
    if (w.length < 3 && !/^\d+$/.test(w) && !NEGATIONS.has(w)) continue;
    if (STOP.has(w)) continue;
    out.add(stem(w));
    if (out.size >= max) break;
  }
  return [...out];
}

/** Jaccard overlap of two stem sets (0..1). */
export function overlap(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0;
  const sb = new Set(b);
  let inter = 0;
  for (const x of new Set(a)) if (sb.has(x)) inter++;
  return inter / (new Set([...a, ...b]).size || 1);
}

/** Share of the smaller set found in the larger one (0..1): "contains the same claim". */
export function containment(a: string[], b: string[]): number {
  const [small, large] = a.length <= b.length ? [a, b] : [b, a];
  if (!small.length) return 0;
  const sl = new Set(large);
  return small.filter((x) => sl.has(x)).length / small.length;
}
