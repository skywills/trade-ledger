import { Decimal } from "decimal.js";
import { useState } from "react";
import type { AnalyticsResponse, DailyPoint } from "../../shared/analytics.js";
import { formatMoney, formatMoneyDelta } from "../../shared/money.js";
import { Link } from "../navigation.js";
import { compactAmount } from "./compact.js";
import { detailHref } from "./query.js";

function monthLabel(month: string) {
  return new Date(`${month}-01T00:00:00Z`).toLocaleString("en", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}
const plural = (count: number, word: string) =>
  `${count} ${word}${count === 1 ? "" : "s"}`;
const trades = (day: DailyPoint) => day.eligible + day.missing;

/** Sum of the month's known results, with how much of it is known. */
export function monthSummary(days: readonly DailyPoint[]) {
  const known = days.filter((day) => day.pnl !== null);
  return {
    total: known.length
      ? known
          .reduce((sum, day) => sum.plus(day.pnl ?? 0), new Decimal(0))
          .toFixed()
      : null,
    trades: days.reduce((count, day) => count + trades(day), 0),
    days: days.length,
    missing: days.reduce((count, day) => count + day.missing, 0),
  };
}

function MonthTotal({
  days,
  currency,
}: {
  days: readonly DailyPoint[];
  currency: string;
}) {
  const summary = monthSummary(days);
  return (
    <p className="calendar-total">
      <span>Month total</span>{" "}
      <strong
        className={
          summary.total === null
            ? undefined
            : summary.total.startsWith("-")
              ? "dashboard-loss"
              : "dashboard-profit"
        }
      >
        {formatMoneyDelta(summary.total, currency)}
      </strong>{" "}
      {currency}
      <span className="dashboard-muted">
        {" · "}
        {plural(summary.trades, "trade")} closed on{" "}
        {plural(summary.days, "day")}
        {summary.missing > 0 && ` · ${summary.missing} without P&L`}
      </span>
    </p>
  );
}

function DayCell({
  data,
  row,
  day,
  strong,
  gridColumnStart,
}: {
  data: AnalyticsResponse;
  row: DailyPoint;
  day: number;
  strong: boolean;
  gridColumnStart: number | undefined;
}) {
  const amount = new Decimal(row.pnl ?? 0);
  const sign =
    row.pnl === null
      ? "unknown"
      : amount.isZero()
        ? "flat"
        : amount.gt(0)
          ? "profit"
          : "loss";
  const count = trades(row);
  const label = formatMoney(row.pnl, data.filters.currency ?? "");
  const title = `${row.date} · ${label} · ${plural(count, "trade")} · ${row.eligible} known · ${row.missing} missing`;
  return (
    <Link
      className={sign + (strong ? " strong" : "")}
      style={gridColumnStart ? { gridColumnStart } : undefined}
      aria-label={title}
      title={title}
      to={detailHref(data, {
        kind: "strategies",
        date: row.date,
        scope: "closed",
      })}
    >
      <span className="day-number">
        {day}
        {row.missing ? " *" : ""}
      </span>
      <strong>{row.pnl === null ? "?" : compactAmount(row.pnl)}</strong>
      <small>
        {count}
        <span className="day-count-word">
          {count === 1 ? " trade" : " trades"}
        </span>
        <span className="day-count-short">×</span>
      </small>
    </Link>
  );
}

export function Calendar({ data }: { data: AnalyticsResponse }) {
  const months = data.monthly.map((m) => m.month);
  const [selected, setSelected] = useState(
    data.daily.at(-1)?.date.slice(0, 7) ?? months.at(-1),
  );
  const month =
    selected && months.includes(selected) ? selected : months.at(-1);
  if (!month || !data.daily.length)
    return (
      <article className="dashboard-panel">
        <h3>Closing calendar</h3>
        <p>No closes in this period.</p>
      </article>
    );
  const start = new Date(`${month}-01T00:00:00Z`);
  const last = new Date(start);
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  const dates = new Map(
    data.daily.filter((d) => d.date.startsWith(month)).map((d) => [d.date, d]),
  );
  const max = [...dates.values()].reduce(
    (n, d) => Decimal.max(n, new Decimal(d.pnl ?? 0).abs()),
    new Decimal(0),
  );
  return (
    <article className="dashboard-panel closing-calendar">
      <div className="dashboard-panel-heading">
        <h3>Closing calendar</h3>
        <select
          aria-label="Calendar month"
          value={month}
          onChange={(e) => setSelected(e.target.value)}
        >
          {months.map((m) => (
            <option value={m} key={m}>
              {monthLabel(m)}
            </option>
          ))}
        </select>
      </div>
      <MonthTotal
        days={[...dates.values()]}
        currency={data.filters.currency ?? ""}
      />
      <div className="day-grid">
        {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
          <span key={d}>{d}</span>
        ))}
        {Array.from({ length: last.getUTCDate() }, (_, i) => {
          const day = i + 1;
          const date = `${month}-${String(day).padStart(2, "0")}`;
          const row = dates.get(date);
          const gridColumnStart =
            day === 1 ? ((start.getUTCDay() + 6) % 7) + 1 : undefined;
          return row ? (
            <DayCell
              key={date}
              data={data}
              row={row}
              day={day}
              strong={
                !max.isZero() && new Decimal(row.pnl ?? 0).abs().gte(max.div(2))
              }
              gridColumnStart={gridColumnStart}
            />
          ) : (
            <span
              key={date}
              style={gridColumnStart ? { gridColumnStart } : undefined}
              className="no-close"
            >
              {day}
            </span>
          );
        })}
      </div>
      <p className="dashboard-muted">
        Select a day for its closed trades. Each cell shows the day’s rounded
        result and the number of trades closed (shown as “3×” on small screens).
        Stronger colour = larger day: at least half the month’s biggest gain or
        loss. * Some P&amp;L missing. ? No known amounts.
      </p>
    </article>
  );
}
