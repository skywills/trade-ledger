/**
 * Scroll restoration for the history router. Positions are remembered per
 * history entry; on Back/Forward the saved position is re-applied, retrying
 * for a bounded time because page data loads asynchronously and the document
 * is usually too short on the first frame.
 */

export type ScrollMemory = ReadonlyMap<string, number>;

const MEMORY_LIMIT = 100;
const RESTORE_ATTEMPTS = 30;
const RESTORE_INTERVAL_MS = 100;

/** Returns a new memory with `key` set most-recent, capped at `limit`. */
export function rememberScroll(
  memory: ScrollMemory,
  key: string,
  top: number,
  limit: number = MEMORY_LIMIT,
): ScrollMemory {
  const entries = [...memory].filter(([existing]) => existing !== key);
  return new Map([...entries, [key, top] as const].slice(-limit));
}

export interface ScrollEnvironment {
  scrollTo: (top: number) => void;
  /** Largest scroll offset the document can currently reach. */
  maxScroll: () => number;
  /** Runs `run` later; returns a function that cancels it. */
  schedule: (run: () => void, delayMs: number) => () => void;
}

/**
 * Scrolls to `target`, retrying while the content is still too short to reach
 * it. Returns a cancel function; cancelling stops any further attempt.
 */
export function restoreScroll(
  target: number,
  env: ScrollEnvironment,
  {
    attempts = RESTORE_ATTEMPTS,
    intervalMs = RESTORE_INTERVAL_MS,
  }: { attempts?: number; intervalMs?: number } = {},
): () => void {
  let cancelPending: (() => void) | null = null;
  let cancelled = false;
  function attempt(remaining: number): void {
    cancelPending = null;
    if (cancelled) return;
    env.scrollTo(target);
    if (env.maxScroll() >= target || remaining <= 1) return;
    cancelPending = env.schedule(() => attempt(remaining - 1), intervalMs);
  }
  attempt(attempts);
  return () => {
    cancelled = true;
    cancelPending?.();
    cancelPending = null;
  };
}

const USER_SCROLL_EVENTS = ["wheel", "touchstart", "keydown"] as const;

/**
 * Restores the window scroll position. Any scroll gesture from the user ends
 * the retries so the page never fights their input.
 */
export function restoreWindowScroll(target: number): () => void {
  const cancelRestore = restoreScroll(target, {
    scrollTo: (top) => window.scrollTo({ top }),
    maxScroll: () => document.documentElement.scrollHeight - window.innerHeight,
    schedule: (run, delayMs) => {
      const timer = window.setTimeout(run, delayMs);
      return () => window.clearTimeout(timer);
    },
  });
  function stop(): void {
    cancelRestore();
    for (const type of USER_SCROLL_EVENTS)
      window.removeEventListener(type, stop);
  }
  for (const type of USER_SCROLL_EVENTS)
    window.addEventListener(type, stop, { passive: true });
  return stop;
}
