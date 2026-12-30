import { describe, expect, it, vi } from "vitest";
import { rememberScroll, restoreScroll } from "../../src/web/scroll.js";

function env(heights: number[]) {
  const pending: Array<() => void> = [];
  let attempt = 0;
  const scrolled: number[] = [];
  return {
    scrolled,
    pending,
    scrollTo: (top: number) => {
      scrolled.push(top);
    },
    maxScroll: () => heights[Math.min(attempt, heights.length - 1)] ?? 0,
    schedule: (run: () => void) => {
      pending.push(run);
      return () => {
        const at = pending.indexOf(run);
        if (at >= 0) pending.splice(at, 1);
      };
    },
    tick: () => {
      attempt++;
      pending.shift()?.();
    },
  };
}

describe("scroll memory", () => {
  it("returns a new map and leaves the original untouched", () => {
    const empty: ReadonlyMap<string, number> = new Map();
    const next = rememberScroll(empty, "a", 120);
    expect(empty.size).toBe(0);
    expect(next.get("a")).toBe(120);
  });

  it("drops the oldest entries beyond the limit", () => {
    let memory: ReadonlyMap<string, number> = new Map();
    for (const key of ["a", "b", "c"])
      memory = rememberScroll(memory, key, 1, 2);
    expect([...memory.keys()]).toEqual(["b", "c"]);
  });

  it("refreshes an existing entry instead of duplicating it", () => {
    let memory = rememberScroll(new Map(), "a", 1, 2);
    memory = rememberScroll(memory, "b", 2, 2);
    memory = rememberScroll(memory, "a", 3, 2);
    expect([...memory.entries()]).toEqual([
      ["b", 2],
      ["a", 3],
    ]);
  });
});

describe("restoreScroll", () => {
  it("scrolls once when the content is already tall enough", () => {
    const e = env([900]);
    restoreScroll(600, e);
    expect(e.scrolled).toEqual([600]);
    expect(e.pending).toHaveLength(0);
  });

  it("retries until async content makes the position reachable", () => {
    const e = env([0, 200, 800]);
    restoreScroll(600, e);
    expect(e.pending).toHaveLength(1);
    e.tick();
    e.tick();
    expect(e.scrolled).toEqual([600, 600, 600]);
    expect(e.pending).toHaveLength(0);
  });

  it("gives up after the bounded number of attempts", () => {
    const e = env([0]);
    restoreScroll(600, e, { attempts: 3 });
    e.tick();
    e.tick();
    e.tick();
    expect(e.scrolled).toHaveLength(3);
    expect(e.pending).toHaveLength(0);
  });

  it("stops retrying once cancelled", () => {
    const e = env([0]);
    const cancel = restoreScroll(600, e);
    cancel();
    expect(e.pending).toHaveLength(0);
    const scrollTo = vi.spyOn(e, "scrollTo");
    e.tick();
    expect(scrollTo).not.toHaveBeenCalled();
  });
});
