import { describe, expect, it } from "vitest";
import { groupStrategies } from "../../src/server/strategies/grouping.js";
import type {
  Decision,
  Execution,
  LedgerSnapshot,
} from "../../src/shared/domain.js";
import { execution, put, stock } from "../fixtures/lifecycles.js";

const resolveId = (account: string, keys: string[]): string =>
  `${account}:${[...keys].sort().join("+")}`;

function ledger(executions: Execution[]): LedgerSnapshot {
  return {
    id: "ledger",
    inputHash: "input",
    executions,
    lots: [],
    issues: [],
    conflicts: 0,
  };
}

function reportedLot(
  close: Execution,
  opened: string,
  quantity: string,
): LedgerSnapshot["lots"][number] {
  return {
    rowNumber: 1,
    section: null,
    kind: "lot",
    issues: [],
    reportTimezone: "UTC",
    fields: {
      ClientAccountID: close.account,
      TradeID: close.key,
      OpenDateTime: opened,
      Quantity: quantity,
    },
  };
}

function decision(
  kind: string,
  payload: Record<string, unknown>,
  sequence = 1,
): Decision {
  return {
    id: `decision-${sequence}`,
    sequence,
    kind,
    payload,
    sources: [],
    strategyIds: [],
    supersedesId: null,
  };
}

const open = (key: string, quantity = "10", cash = "-100") =>
  execution(key, stock, quantity, cash, 1, "open");
const close = (key: string, quantity = "-4", cash = "60") =>
  execution(key, stock, quantity, cash, 2, "close");

function canonical(result: ReturnType<typeof groupStrategies>) {
  return {
    ...result,
    strategies: result.strategies.map((s) => ({
      ...s,
      positions: [...s.positions].sort((a, b) =>
        a.instrumentKey.localeCompare(b.instrumentKey),
      ),
    })),
  };
}

describe("grouping phase contracts", () => {
  it.each([false, true])(
    "consumes the option fill with the reported basis inside one order (hedge %s)",
    (hedged) => {
      const first = execution("first", put, "1", "-100", 1, "open");
      const second = execution("second", put, "1", "-200", 2, "open");
      first.brokerIds = second.brokerIds = { IBOrderID: "order" };
      first.basis = "100";
      second.basis = "200";
      const sale = execution("sale", put, "-1", "250", 3, "close");
      sale.basis = "-200";
      const last = execution("last", put, "-1", "300", 4, "close");
      last.brokerIds.TradeID = last.key;
      const input = ledger([first, second, sale, last]);
      if (hedged) {
        const hedge = execution("hedge", stock, "10", "-250", 1, "open");
        hedge.brokerIds = first.brokerIds;
        input.executions.push(hedge);
      }
      input.lots = [reportedLot(last, first.rawDateTime, "-1")];
      const result = groupStrategies(input, [], resolveId);
      expect(result.strategies).toHaveLength(1);
      expect(result.strategies[0]?.positions).toContainEqual({
        instrumentKey: put.key,
        quantity: "0",
      });
    },
  );

  it.each([
    {
      retained: "-1",
      cash: "115",
      pnl: "11",
      expected: [
        ["A:first", "-1", "115", "11"],
        ["A:second", "-2", "215", "-1"],
      ],
    },
    {
      retained: "-0.5",
      cash: "65",
      pnl: "4",
      expected: [
        ["A:first", "-1", "118", "18"],
        ["A:second", "-2", "212", "-8"],
      ],
    },
  ])(
    "reconciles a retained $retained share against the full broker lot partition",
    ({ retained, cash, pnl, expected }) => {
      const first = execution("first", stock, "1", "-100", 1, "open");
      const second = execution("second", stock, "2", "-220", 2, "open");
      const sale = execution("sale", stock, "-3", "330", 3, "close");
      sale.brokerIds.TradeID = sale.key;
      sale.brokerPnl = "10";
      const input = ledger([first, second, sale]);
      input.lots = [
        reportedLot(sale, first.rawDateTime, "-1"),
        reportedLot(sale, second.rawDateTime, "-2"),
      ];
      const manual = decision("manual_allocation", {
        strategyId: "A:first",
        source: sale.sources[0],
        allocations: [
          {
            executionKey: sale.key,
            quantity: retained,
            netCash: cash,
            brokerPnl: pnl,
          },
        ],
      });
      const result = groupStrategies(input, [manual], resolveId);
      expect(
        result.allocations
          .filter((a) => a.role === "close")
          .map((a) => [a.strategyId, a.quantity, a.netCash, a.brokerPnl]),
      ).toEqual(expected);
    },
  );

  it.each([["-2"], ["-1", "-1"]])(
    "applies date-only evidence that exhausts all matching intraday fills (%s)",
    (...quantities) => {
      const first = open("first", "1", "-100");
      const second = open("second", "1", "-140");
      second.rawDateTime = second.rawDateTime.replace("12:00", "15:00");
      first.brokerIds = second.brokerIds = { IBOrderID: "order" };
      const sale = close("sale", "-2", "300");
      sale.brokerIds.TradeID = sale.key;
      const input = ledger([first, second, sale]);
      input.lots = quantities.map((q) => reportedLot(sale, first.date, q));
      expect(
        groupStrategies(input, [], resolveId).strategies.map((s) => [
          s.id,
          s.status,
        ]),
      ).toEqual([["A:first+second", "closed"]]);
    },
  );

  it.each([
    { total: "-130", secondTake: "-30", prior: [] },
    { total: "-150", secondTake: "-50", prior: ["-20"] },
  ])(
    "assigns the dated remainder to the sole unexhausted fill ($total)",
    ({ total, secondTake, prior }) => {
      const first = open("first", "100", "-1000");
      const second = open("second", "100", "-1400");
      second.rawDateTime = second.rawDateTime.replace("12:00", "15:00");
      const sale = close("sale", total, "2400");
      sale.brokerIds.TradeID = sale.key;
      const input = ledger([first, second, sale]);
      input.lots = [
        reportedLot(sale, first.date, "-30"),
        reportedLot(sale, first.rawDateTime, "-100"),
        ...prior.map((q) => reportedLot(sale, second.rawDateTime, q)),
      ];
      for (const lots of [input.lots, [...input.lots].reverse()]) {
        const result = groupStrategies({ ...input, lots }, [], resolveId);
        expect(
          result.allocations
            .filter((a) => a.role === "close")
            .map((a) => [a.strategyId, a.quantity]),
        ).toEqual([
          ["A:first", "-100"],
          ["A:second", secondTake],
        ]);
      }
    },
  );

  it("preserves partial-close exposure, allocations and identity regardless of input order", () => {
    const opening = open("opening");
    const closing = close("closing");
    const input = ledger([opening, closing]);
    const before = structuredClone(input);
    const result = groupStrategies(input, [], resolveId);
    expect(result.strategies).toHaveLength(1);
    expect(result.strategies[0]).toMatchObject({
      id: "A:opening",
      status: "partially_closed",
      positions: [{ instrumentKey: "stock", quantity: "6" }],
    });
    expect(result.allocations).toEqual([
      {
        strategyId: "A:opening",
        executionKey: "closing",
        quantity: "-4",
        netCash: "60",
        brokerPnl: "0",
        pnlEstimated: false,
        role: "close",
      },
      {
        strategyId: "A:opening",
        executionKey: "opening",
        quantity: "10",
        netCash: "-100",
        brokerPnl: null,
        pnlEstimated: false,
        role: "open",
      },
    ]);
    expect(result.issues).toEqual([]);
    expect(
      canonical(groupStrategies(ledger([closing, opening]), [], resolveId)),
    ).toEqual(canonical(result));
    expect(input).toEqual(before);
  });

  it("reserves only manual units and cash before matching the residual opening", () => {
    const opening = open("opening");
    const closing = close("closing", "-6", "90");
    const decisions = [
      decision("manual_allocation", {
        strategyId: "manual",
        source: opening.sources[0],
        allocations: [
          {
            executionKey: opening.key,
            quantity: "4",
            netCash: "-40",
            brokerPnl: null,
          },
        ],
      }),
    ];
    const retained = structuredClone(decisions);
    const result = groupStrategies(
      ledger([opening, closing]),
      decisions,
      resolveId,
    );
    expect(result.allocations).toEqual([
      {
        strategyId: "A:opening",
        executionKey: "closing",
        quantity: "-6",
        netCash: "90",
        brokerPnl: "0",
        pnlEstimated: false,
        role: "close",
      },
      {
        strategyId: "A:opening",
        executionKey: "opening",
        quantity: "6",
        netCash: "-60",
        brokerPnl: null,
        pnlEstimated: false,
        role: "open",
      },
      {
        strategyId: "manual",
        executionKey: "opening",
        quantity: "4",
        netCash: "-40",
        brokerPnl: null,
        pnlEstimated: false,
        role: "open",
      },
    ]);
    expect(
      result.strategies.map((s) => ({
        id: s.id,
        status: s.status,
        positions: s.positions,
      })),
    ).toEqual([
      {
        id: "A:opening",
        status: "closed",
        positions: [{ instrumentKey: "stock", quantity: "0" }],
      },
      {
        id: "manual",
        status: "open",
        positions: [{ instrumentKey: "stock", quantity: "4" }],
      },
    ]);
    expect(result.watermark).toBe(1);
    expect(result.issues).toEqual([]);
    expect(decisions).toEqual(retained);
  });

  it("deduplicates retained allocations without reserving exposure twice", () => {
    const opening = open("opening");
    const payload = {
      strategyId: "manual",
      source: opening.sources[0],
      allocations: [
        {
          executionKey: opening.key,
          quantity: "4",
          netCash: "-40",
          brokerPnl: null,
        },
      ],
    };
    const result = groupStrategies(
      ledger([opening]),
      [
        decision("manual_allocation", payload),
        decision("manual_allocation", payload, 2),
      ],
      resolveId,
    );
    expect(
      result.allocations.map((a) => [a.strategyId, a.quantity, a.netCash]),
    ).toEqual([
      ["A:opening", "6", "-60"],
      ["manual", "4", "-40"],
    ]);
    expect(result.issues).toEqual([
      {
        key: "strategy:DUPLICATE_ALLOCATION:manual:imp:1",
        code: "DUPLICATE_ALLOCATION",
        severity: "warning",
        sources: opening.sources,
      },
    ]);
    expect(result.watermark).toBe(2);
  });

  it("consolidates merged positions and remaps allocations to the retained identity", () => {
    const decisions = [
      decision("group_merge", {
        chosenStrategyId: "A:first",
        mergedStrategyIds: ["A:second"],
      }),
    ];
    const result = groupStrategies(
      ledger([open("first", "3", "-30"), open("second", "2", "-20")]),
      decisions,
      resolveId,
    );
    expect(result.strategies).toHaveLength(1);
    expect(result.strategies[0]).toMatchObject({
      id: "A:first",
      status: "open",
      positions: [{ instrumentKey: "stock", quantity: "5" }],
    });
    expect(
      result.allocations.map((a) => [
        a.strategyId,
        a.executionKey,
        a.quantity,
        a.netCash,
      ]),
    ).toEqual([
      ["A:first", "first", "3", "-30"],
      ["A:first", "second", "2", "-20"],
    ]);
    expect(result.issues).toEqual([]);
  });
});

describe("full exits across orders with simultaneous fills", () => {
  for (const instrument of [put, stock]) {
    it(
      "consumes every remaining " +
        instrument.assetClass +
        " lot when their order cannot affect ownership",
      () => {
        const a = execution("a", instrument, "1", "-10", 1, "open");
        const b = execution("b", instrument, "1", "-11", 1, "open");
        a.brokerIds = b.brokerIds = { IBOrderID: "same" };
        const c = execution("c", instrument, "2", "-24", 2, "open");
        const exit = execution(
          "exit",
          instrument,
          "-4",
          "0",
          4,
          "close",
          instrument === stock ? "trade" : "expiry",
        );
        for (const inputs of [
          [a, b, c, exit],
          [exit, c, b, a],
        ]) {
          const result = groupStrategies(ledger(inputs), [], resolveId);
          expect(result.strategies.map((s) => s.status)).toEqual([
            "closed",
            "closed",
          ]);
          expect(result.issues.map((i) => i.code)).not.toContain(
            "MISSING_OPENING",
          );
          expect(
            result.allocations
              .filter((x) => x.role === "close")
              .map((x) => x.quantity),
          ).toEqual(["-2", "-2"]);
        }
      },
    );
  }
  it("leaves a partial exit that would require choosing a tied fill for review", () => {
    const a = open("a", "1"),
      b = open("b", "1");
    a.brokerIds = b.brokerIds = { IBOrderID: "same" };
    const result = groupStrategies(
      ledger([
        a,
        b,
        execution("c", stock, "2", "-20", 2, "open"),
        execution("exit", stock, "-3", "30", 4, "close"),
      ]),
      [],
      resolveId,
    );
    expect(result.strategies.some((s) => s.status === "unresolved")).toBe(true);
  });
});
