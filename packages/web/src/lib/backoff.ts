/** Reconnect delay: exponential from `base` up to `max`, with up to 25% jitter. attempt starts at 0. */
export function backoffDelay(attempt: number, opts: { base?: number; max?: number; random?: () => number } = {}): number {
  const base = opts.base ?? 500;
  const max = opts.max ?? 30_000;
  const rnd = opts.random ?? Math.random;
  const exp = Math.min(max, base * 2 ** Math.max(0, Math.min(attempt, 20)));
  return Math.round(exp * (0.75 + rnd() * 0.25));
}

export interface Trying {
  /** Try now instead of waiting out the delay (the person pressed Retry). */
  now(): void;
  /** No more tries; an answer on its way is not reported. */
  stop(): void;
}

/**
 * Makes a request until it is answered: after a failure it is made again by itself, 1 s later, then 2 s, 4 s… up to
 * `max` (15 s). `failed` hears every failure with how many there were in a row; `again` may say that asking again by
 * itself will not help (the hub refused: a 4xx), and then only `now()` asks again.
 */
export function keepTrying<T>(
  load: () => Promise<T>,
  on: { done(value: T): void; failed(error: unknown, failures: number): void; again?(error: unknown): boolean; base?: number; max?: number; random?: () => number },
): Trying {
  let failures = 0;
  let run = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const attempt = () => {
    const mine = ++run;
    clearTimeout(timer);
    timer = undefined;
    load().then(
      (value) => {
        if (mine !== run) return;
        failures = 0;
        on.done(value);
      },
      (error) => {
        if (mine !== run) return;
        failures++;
        on.failed(error, failures);
        if (on.again?.(error) === false) return;
        timer = setTimeout(attempt, backoffDelay(failures - 1, { base: on.base ?? 1000, max: on.max ?? 15_000, random: on.random }));
      },
    );
  };
  attempt();
  return {
    now: attempt,
    stop: () => {
      run++;
      clearTimeout(timer);
      timer = undefined;
    },
  };
}
