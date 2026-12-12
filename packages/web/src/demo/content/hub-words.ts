// The hub's own words the demo hub writes into a task (the notes in its chat, the question it waits with, the lines on
// its steps): copied from core's catalogs (packages/core/src/locales/{en,ru}.ts), which is server code the demo's
// bundle cannot take whole. hub-words.test.ts holds every line to core's, so the demo says what a real hub says. It
// stands with the demo's other per-locale texts (the web UI keeps Russian out of every other folder).

import { format, type Locale } from "@piomio/shared/i18n";

export const HUB_WORDS = {
  en: {
    "workflow.gate": "“{stage}”: your turn. Approve it to go on, or write what to change.",
    "workflow.reworkNote": "“{stage}” sent the work back (round {round} of {max}): {summary}",
    "workflow.roundsUsed": "“{stage}” failed: {summary}. The work went back {n, plural, one {once} other {# times}} already, so it waits for you: rework, retry, skip it, or write what to change.",
    "workflow.decisions.asked": "A choice for you: {question} — going on with “{assume}” meanwhile.",
    "workflow.decisions.confirmed": "{question} — “{answer}”, as assumed.",
    "workflow.decisions.held": "Done up to delivery. {n, plural, one {# choice I made for you waits} other {# choices I made for you wait}} for your word: confirm, or change any.",
    "workflow.reworkByYouNote": "You sent the work back to rework: {note}",
    "workflow.criteria.checked": "checked by the hub: {command}",
    "budget.reached": "Spent {spent} of the {cap} budget. Continue for {more} more, or stop here?",
    "budget.extended": "The budget grew by {more}: {cap} now.",
    "workflow.away.moving": "Getting the code to {computer}",
    "workflow.ship.card": "Ship “{title}” (branch {branch}): {what}. The work read outside content, so it goes out only on your yes.",
    "workflow.ship.cardRepo": "{repo}: {what}",
    "workflow.ship.step.pr": "push and open a pull request",
    "workflow.ship.step.ci": "wait for CI",
    "workflow.ship.step.merge": "merge it",
    "workflow.ship.ciPending": "Waiting for checks",
    "workflow.ship.ciPassed": "{n, plural, one {The check passed} other {All # checks passed}}",
    "workflow.ship.merged": "{pr} merged",
    "workflow.ship.waitsYes": "Waits for your yes",
    "workflow.approvedByYou": "Approved by you",
  },
  ru: {
    "workflow.gate": "«{stage}»: ваш ход. Одобрите, чтобы идти дальше, или напишите, что поменять.",
    "workflow.reworkNote": "«{stage}» — обратно на доработку (круг {round} из {max}): {summary}",
    "workflow.roundsUsed": "«{stage}» не прошло: {summary}. Работа уже {n, plural, one {# раз возвращалась} few {# раза возвращалась} many {# раз возвращалась} other {# раза возвращалась}} на доработку, поэтому ждёт вас: доработка, повтор, пропуск — или напишите, что поменять.",
    "workflow.decisions.asked": "Решение за вами: {question} — пока иду с вариантом «{assume}».",
    "workflow.decisions.confirmed": "{question} — «{answer}», как и предполагалось.",
    "workflow.decisions.held": "Сделано до отправки. {n, plural, one {# решение, принятое за вас, ждёт} few {# решения, принятые за вас, ждут} other {# решений, принятых за вас, ждут}} вашего слова: подтвердите или поменяйте любое.",
    "workflow.reworkByYouNote": "Вы вернули работу на доработку: {note}",
    "workflow.criteria.checked": "проверено хабом: {command}",
    "budget.reached": "Потрачено {spent} из бюджета {cap}. Продолжить ещё на {more} или остановиться?",
    "budget.extended": "Бюджет вырос на {more}: теперь {cap}.",
    "workflow.away.moving": "Код едет на {computer}",
    "workflow.ship.card": "Отправить «{title}» (ветка {branch}): {what}. Работа читала внешний контент, поэтому уходит только после вашего «да».",
    "workflow.ship.cardRepo": "{repo}: {what}",
    "workflow.ship.step.pr": "отправить ветку и открыть pull request",
    "workflow.ship.step.ci": "дождаться CI",
    "workflow.ship.step.merge": "слить его",
    "workflow.ship.ciPending": "Ждём проверки",
    "workflow.ship.ciPassed": "{n, plural, one {Проверка прошла} few {Все # проверки прошли} many {Все # проверок прошли} other {Все # проверки прошли}}",
    "workflow.ship.merged": "{pr} слит",
    "workflow.ship.waitsYes": "Ждёт вашего «да»",
    "workflow.approvedByYou": "Одобрено вами",
  },
} as const;

export type HubWord = keyof (typeof HUB_WORDS)["en"];

/** A hub message in the demo world's language (English when the catalog has no such language). */
export function hubWords(locale: string, key: HubWord, params: Record<string, string | number> = {}): string {
  const lang: Locale = locale === "ru" ? "ru" : "en";
  return format(HUB_WORDS[lang][key], params, lang);
}
