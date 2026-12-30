import { afterEach, describe, expect, it, vi } from "vitest";
import {
  confirmDiscardUnsaved,
  DEFAULT_UNSAVED_MESSAGE,
  hasUnsavedChanges,
  registerUnsavedGuard,
} from "../../src/web/unsaved.js";

function fakeWindow(answer: boolean) {
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  const win = {
    confirm: vi.fn(() => answer),
    addEventListener: (type: string, fn: (event: unknown) => void) => {
      const set = listeners.get(type) ?? new Set();
      set.add(fn);
      listeners.set(type, set);
    },
    removeEventListener: (type: string, fn: (event: unknown) => void) => {
      listeners.get(type)?.delete(fn);
    },
    fire: (type: string, event: unknown) => {
      for (const fn of listeners.get(type) ?? []) fn(event);
    },
    count: (type: string) => listeners.get(type)?.size ?? 0,
  };
  vi.stubGlobal("window", win);
  return win;
}

afterEach(() => vi.unstubAllGlobals());

describe("unsaved-changes guard", () => {
  it("lets navigation through without asking when nothing is dirty", () => {
    const win = fakeWindow(false);
    expect(hasUnsavedChanges()).toBe(false);
    expect(confirmDiscardUnsaved()).toBe(true);
    expect(win.confirm).not.toHaveBeenCalled();
  });

  it("asks before leaving while a guard is registered and stops asking once released", () => {
    const win = fakeWindow(false);
    const release = registerUnsavedGuard();
    expect(hasUnsavedChanges()).toBe(true);
    expect(confirmDiscardUnsaved()).toBe(false);
    expect(win.confirm).toHaveBeenCalledWith(DEFAULT_UNSAVED_MESSAGE);
    release();
    expect(hasUnsavedChanges()).toBe(false);
    expect(confirmDiscardUnsaved()).toBe(true);
    expect(win.confirm).toHaveBeenCalledTimes(1);
  });

  it("uses the most recent guard's message and proceeds when confirmed", () => {
    const win = fakeWindow(true);
    const first = registerUnsavedGuard("first");
    const second = registerUnsavedGuard("second");
    expect(confirmDiscardUnsaved()).toBe(true);
    expect(win.confirm).toHaveBeenCalledWith("second");
    second();
    first();
  });

  it("blocks a page unload only while dirty", () => {
    const win = fakeWindow(true);
    const release = registerUnsavedGuard();
    const event = { preventDefault: vi.fn(), returnValue: undefined };
    win.fire("beforeunload", event);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(event.returnValue).toBe(DEFAULT_UNSAVED_MESSAGE);
    release();
    expect(win.count("beforeunload")).toBe(0);
  });

  it("releasing twice does not release another guard", () => {
    fakeWindow(true);
    const first = registerUnsavedGuard();
    const second = registerUnsavedGuard();
    first();
    first();
    expect(hasUnsavedChanges()).toBe(true);
    second();
    expect(hasUnsavedChanges()).toBe(false);
  });
});
