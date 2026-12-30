import { useEffect } from "react";

/**
 * Unsaved-changes guard. A form marks itself dirty with `useUnsavedGuard`;
 * while any guard is held, closing or reloading the tab triggers the browser's
 * own leave prompt and in-app navigation (`navigate`, `<Link>`, Back/Forward)
 * asks for confirmation first.
 */

export const DEFAULT_UNSAVED_MESSAGE =
  "You have unsaved changes. Leave this page and discard them?";

/** Insertion-ordered registry of the guards currently held. */
const guards = new Map<symbol, string>();

function onBeforeUnload(event: BeforeUnloadEvent): void {
  const message = [...guards.values()].at(-1);
  if (message === undefined) return;
  event.preventDefault();
  // Legacy browsers only prompt when returnValue is set.
  event.returnValue = message;
}

/** True while at least one form has unsaved input. */
export function hasUnsavedChanges(): boolean {
  return guards.size > 0;
}

/**
 * Holds a guard until the returned release function is called. Prefer
 * `useUnsavedGuard` in components; this is for non-React callers.
 */
export function registerUnsavedGuard(
  message: string = DEFAULT_UNSAVED_MESSAGE,
): () => void {
  const token = Symbol("unsaved-guard");
  if (guards.size === 0)
    window.addEventListener("beforeunload", onBeforeUnload);
  guards.set(token, message);
  return () => {
    if (!guards.delete(token) || guards.size > 0) return;
    window.removeEventListener("beforeunload", onBeforeUnload);
  };
}

/**
 * Returns true when it is fine to leave: nothing is dirty, or the user
 * confirmed discarding their input.
 */
export function confirmDiscardUnsaved(): boolean {
  const message = [...guards.values()].at(-1);
  return message === undefined || window.confirm(message);
}

/** Guards the current page against losing input while `dirty` is true. */
export function useUnsavedGuard(dirty: boolean, message?: string): void {
  useEffect(
    () => (dirty ? registerUnsavedGuard(message) : undefined),
    [dirty, message],
  );
}
