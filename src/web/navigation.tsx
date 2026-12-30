import {
  type AnchorHTMLAttributes,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useState,
} from "react";
import { rememberScroll, type ScrollMemory } from "./scroll.js";
import { confirmDiscardUnsaved } from "./unsaved.js";

/**
 * Minimal history router. No router dependency is added; `pushState` plus the
 * `popstate` event is enough for the six frontend paths this app needs.
 *
 * Every history entry is stamped with a key and an index (kept in
 * `history.state`, so they survive a reload). The key lets the shell restore
 * the scroll position of an entry on Back/Forward; the index lets a Back that
 * would discard unsaved input be undone.
 */

export interface Location {
  pathname: string;
  search: string;
}

/** How the app arrived at the current history entry. */
export type NavigationType = "load" | "push" | "replace" | "pop";

interface Entry {
  key: string;
  index: number;
}

let current: Entry = { key: "entry-0", index: 0 };
let lastType: NavigationType = "load";
let installed = false;
let keyCounter = 0;
let scrollMemory: ScrollMemory = new Map();

function newKey(): string {
  keyCounter += 1;
  return `${Date.now().toString(36)}-${keyCounter}`;
}

function readEntry(state: unknown): Entry | null {
  if (typeof state !== "object" || state === null) return null;
  const { tlKey, tlIndex } = state as { tlKey?: unknown; tlIndex?: unknown };
  return typeof tlKey === "string" && typeof tlIndex === "number"
    ? { key: tlKey, index: tlIndex }
    : null;
}

function stamped(entry: Entry, base: unknown = null): Record<string, unknown> {
  return {
    ...(typeof base === "object" && base !== null ? base : {}),
    tlKey: entry.key,
    tlIndex: entry.index,
  };
}

function saveCurrentScroll(): void {
  scrollMemory = rememberScroll(scrollMemory, current.key, window.scrollY);
}

function readLocation(): Location {
  return { pathname: window.location.pathname, search: window.location.search };
}

/**
 * Runs before every other `popstate` listener (it is registered at startup),
 * so it can veto a Back/Forward that would discard unsaved input.
 */
function onPopState(event: PopStateEvent): void {
  const entry = readEntry(window.history.state);
  // Already recorded: our own navigate(), or landing back after a veto.
  if (entry?.key === current.key) return;
  if (entry === null) {
    if (event.isTrusted) {
      // An in-page anchor (#section) created a new entry.
      saveCurrentScroll();
      current = { key: newKey(), index: current.index + 1 };
      lastType = "push";
    } else {
      // Code updated the address by hand and announced it; stay on this entry.
      lastType = "replace";
    }
    window.history.replaceState(stamped(current, window.history.state), "");
    return;
  }
  const delta = current.index - entry.index;
  if (delta !== 0 && !confirmDiscardUnsaved()) {
    event.stopImmediatePropagation();
    window.history.go(delta);
    return;
  }
  saveCurrentScroll();
  current = entry;
  lastType = "pop";
}

/**
 * Starts history tracking. Call once, before the app renders, so the guard
 * listener is ahead of the location listeners.
 */
export function installNavigation(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;
  current = readEntry(window.history.state) ?? { key: newKey(), index: 0 };
  window.history.replaceState(stamped(current, window.history.state), "");
  if ("scrollRestoration" in window.history)
    window.history.scrollRestoration = "manual";
  window.addEventListener("popstate", onPopState);
}

/** The kind of the latest navigation and the key of the entry now shown. */
export function currentNavigation(): { type: NavigationType; key: string } {
  return { type: lastType, key: current.key };
}

/** Scroll offset remembered for a history entry, if it was visited. */
export function savedScrollPosition(key: string): number | undefined {
  return scrollMemory.get(key);
}

/**
 * Moves to `to`. A push asks for confirmation while a form holds an
 * unsaved-changes guard (see `useUnsavedGuard`); pass `force` to skip the
 * question, e.g. right after a successful save. `replace` only rewrites the
 * current entry's address (filters, paging) and is never guarded.
 */
export function navigate(
  to: string,
  { replace = false, force = false } = {},
): void {
  const url = new URL(to, window.location.origin);
  const next = `${url.pathname}${url.search}`;
  if (next === `${window.location.pathname}${window.location.search}`) return;
  if (replace) {
    window.history.replaceState(stamped(current), "", next);
    lastType = "replace";
  } else {
    if (!force && !confirmDiscardUnsaved()) return;
    saveCurrentScroll();
    current = { key: newKey(), index: current.index + 1 };
    window.history.pushState(stamped(current), "", next);
    lastType = "push";
  }
  window.dispatchEvent(new PopStateEvent("popstate"));
}

export function useLocation(): Location {
  const [location, setLocation] = useState<Location>(readLocation);
  useEffect(() => {
    const onChange = () => setLocation(readLocation());
    window.addEventListener("popstate", onChange);
    return () => window.removeEventListener("popstate", onChange);
  }, []);
  return location;
}

export function useQuery(): URLSearchParams {
  const { search } = useLocation();
  return new URLSearchParams(search);
}

interface LinkProps
  extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> {
  to: string;
  children: ReactNode;
}

/** A real anchor that is also keyboard-operable and updates browser history. */
export function Link({ to, children, onClick, ...rest }: LinkProps) {
  const handleClick = useCallback(
    (event: MouseEvent<HTMLAnchorElement>) => {
      onClick?.(event);
      if (event.defaultPrevented) return;
      if (
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }
      event.preventDefault();
      navigate(to);
    },
    [to, onClick],
  );
  return (
    <a href={to} onClick={handleClick} {...rest}>
      {children}
    </a>
  );
}
