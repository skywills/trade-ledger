import { expect, it } from "vitest";
import { connectedLotOwner } from "../../src/server/lifecycles/connected-lots.js";
import { execution, snapshot } from "../fixtures/analytics.js";

it("skips scanning every allocation for every sale when there are no connected calls", () => {
  const projection = snapshot().projection;
  Object.defineProperty(projection, "allocations", {
    get() {
      throw new Error("unexpected allocation scan");
    },
  });
  const close = { strategyId: "stock", executionKey: "close" };
  expect(
    connectedLotOwner(
      close,
      execution({ key: "close" }),
      projection,
      new Map(),
      new Map(),
    ),
  ).toBeUndefined();
});
