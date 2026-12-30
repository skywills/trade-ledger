import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Listener = (event: FakeEvent) => void;
interface FakeEvent {
  type: string;
  isTrusted: boolean;
  stopped?: boolean;
  stopImmediatePropagation: () => void;
}

function trusted(): FakeEvent {
  const event: FakeEvent = {
    type: "popstate",
    isTrusted: true,
    stopImmediatePropagation: () => {
      event.stopped = true;
    },
  };
  return event;
}

function fakeWindow(start = "/a") {
  const listeners = new Map<string, Listener[]>();
  const stack: { url: string; state: unknown }[] = [
    { url: start, state: null },
  ];
  let at = 0;
  const url = () => new URL(stack[at]?.url ?? "/", "http://ledger.test");
  const fire = (event: FakeEvent) => {
    for (const fn of [...(listeners.get(event.type) ?? [])]) {
      if (event.stopped) break;
      fn(event);
    }
  };
  const win = {
    scrollY: 0,
    confirm: vi.fn(() => true),
    location: {
      origin: "http://ledger.test",
      get pathname() {
        return url().pathname;
      },
      get search() {
        return url().search;
      },
    },
    history: {
      scrollRestoration: "auto",
      get state() {
        return stack[at]?.state ?? null;
      },
      pushState(state: unknown, _title: string, next: string) {
        stack.splice(at + 1);
        stack.push({ url: next, state });
        at++;
      },
      replaceState(state: unknown, _title: string, next?: string) {
        stack[at] = { url: next ?? stack[at]?.url ?? "/", state };
      },
      go(delta: number) {
        at += delta;
        fire(trusted());
      },
    },
    addEventListener(type: string, fn: Listener) {
      listeners.set(type, [...(listeners.get(type) ?? []), fn]);
    },
    removeEventListener(type: string, fn: Listener) {
      listeners.set(
        type,
        (listeners.get(type) ?? []).filter((entry) => entry !== fn),
      );
    },
    dispatchEvent: fire,
    /** Browser Back/Forward. */
    travel(delta: number) {
      at += delta;
      fire(trusted());
    },
    path: () => `${url().pathname}${url().search}`,
    depth: () => stack.length,
  };
  vi.stubGlobal("window", win);
  vi.stubGlobal(
    "PopStateEvent",
    class {
      isTrusted = false;
      stopped = false;
      constructor(readonly type: string) {}
      stopImmediatePropagation() {
        this.stopped = true;
      }
    },
  );
  return win;
}

async function load() {
  vi.resetModules();
  const nav = await import("../../src/web/navigation.js");
  const unsaved = await import("../../src/web/unsaved.js");
  return { ...nav, ...unsaved };
}

let win: ReturnType<typeof fakeWindow>;
beforeEach(() => {
  win = fakeWindow();
});
afterEach(() => vi.unstubAllGlobals());

describe("history navigation", () => {
  it("takes over scroll restoration and marks the first entry", async () => {
    const nav = await load();
    nav.installNavigation();
    expect(win.history.scrollRestoration).toBe("manual");
    expect(nav.currentNavigation().type).toBe("load");
  });

  it("records a push as a new entry and notifies location listeners", async () => {
    const nav = await load();
    nav.installNavigation();
    const seen = vi.fn();
    win.addEventListener("popstate", seen);
    const first = nav.currentNavigation().key;
    nav.navigate("/b?x=1");
    expect(win.path()).toBe("/b?x=1");
    expect(seen).toHaveBeenCalledTimes(1);
    expect(nav.currentNavigation().type).toBe("push");
    expect(nav.currentNavigation().key).not.toBe(first);
  });

  it("does nothing when the target is the current address", async () => {
    const nav = await load();
    nav.installNavigation();
    nav.navigate("/a");
    expect(win.depth()).toBe(1);
    expect(nav.currentNavigation().type).toBe("load");
  });

  it("keeps the same entry on replace", async () => {
    const nav = await load();
    nav.installNavigation();
    const first = nav.currentNavigation().key;
    nav.navigate("/a?page=2", { replace: true });
    expect(win.depth()).toBe(1);
    expect(nav.currentNavigation()).toEqual({ type: "replace", key: first });
  });

  it("remembers the scroll position of the entry being left and offers it on Back", async () => {
    const nav = await load();
    nav.installNavigation();
    const first = nav.currentNavigation().key;
    win.scrollY = 640;
    nav.navigate("/b");
    win.scrollY = 90;
    const second = nav.currentNavigation().key;
    win.travel(-1);
    expect(nav.currentNavigation()).toEqual({ type: "pop", key: first });
    expect(nav.savedScrollPosition(first)).toBe(640);
    win.travel(1);
    expect(nav.currentNavigation()).toEqual({ type: "pop", key: second });
    expect(nav.savedScrollPosition(second)).toBe(90);
  });

  it("asks before an in-app link leaves unsaved work and stays when declined", async () => {
    const nav = await load();
    nav.installNavigation();
    const release = nav.registerUnsavedGuard();
    win.confirm.mockReturnValue(false);
    nav.navigate("/b");
    expect(win.path()).toBe("/a");
    win.confirm.mockReturnValue(true);
    nav.navigate("/b");
    expect(win.path()).toBe("/b");
    release();
  });

  it("skips the question for forced and replace navigations", async () => {
    const nav = await load();
    nav.installNavigation();
    const release = nav.registerUnsavedGuard();
    win.confirm.mockReturnValue(false);
    nav.navigate("/a?tab=2", { replace: true });
    nav.navigate("/b", { force: true });
    expect(win.path()).toBe("/b");
    expect(win.confirm).not.toHaveBeenCalled();
    release();
  });

  it("undoes a declined Back so the page and address stay put", async () => {
    const nav = await load();
    nav.installNavigation();
    nav.navigate("/b");
    const key = nav.currentNavigation().key;
    const seen = vi.fn();
    win.addEventListener("popstate", seen);
    const release = nav.registerUnsavedGuard();
    win.confirm.mockReturnValue(false);
    win.travel(-1);
    expect(win.path()).toBe("/b");
    expect(nav.currentNavigation().key).toBe(key);
    // Only the corrective move reaches the page; the vetoed one never does.
    expect(seen).toHaveBeenCalledTimes(1);
    release();
  });

  it("treats a hand-rolled history update as staying on the current entry", async () => {
    const nav = await load();
    nav.installNavigation();
    const first = nav.currentNavigation().key;
    win.history.replaceState({}, "", "/a?filter=1");
    win.dispatchEvent(new PopStateEvent("popstate") as unknown as FakeEvent);
    expect(nav.currentNavigation()).toEqual({ type: "replace", key: first });
  });

  it("treats an in-page anchor jump as a new entry without asking", async () => {
    const nav = await load();
    nav.installNavigation();
    const first = nav.currentNavigation().key;
    const release = nav.registerUnsavedGuard();
    win.history.pushState(null, "", "/a#rebuild");
    win.dispatchEvent(trusted());
    expect(nav.currentNavigation().type).toBe("push");
    expect(nav.currentNavigation().key).not.toBe(first);
    expect(win.confirm).not.toHaveBeenCalled();
    release();
  });
});
