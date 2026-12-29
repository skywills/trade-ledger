import { Decimal } from "decimal.js";
import { useState } from "react";
import type { AnalyticsResponse } from "../../shared/analytics.js";
import { formatMoney } from "../../shared/money.js";
import { Link } from "../navigation.js";
import { detailHref } from "./query.js";

function monthLabel(month: string) {
  return new Date(`${month}-01T00:00:00Z`).toLocaleString("en", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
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
  const currency = data.filters.currency ?? "";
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
      <div className="day-grid">
        {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
          <span key={d}>{d}</span>
        ))}
        {Array.from({ length: last.getUTCDate() }, (_, i) => {
          const day = i + 1;
          const date = `${month}-${String(day).padStart(2, "0")}`;
          const row = dates.get(date);
          const style =
            day === 1
              ? { gridColumnStart: ((start.getUTCDay() + 6) % 7) + 1 }
              : undefined;
          if (!row)
            return (
              <span key={date} style={style} className="no-close">
                {day}
              </span>
            );
          const amount = new Decimal(row.pnl ?? 0);
          const sign =
            row.pnl === null
              ? "unknown"
              : amount.isZero()
                ? "flat"
                : amount.gt(0)
                  ? "profit"
                  : "loss";
          const label = formatMoney(row.pnl, currency);
          const strong = !max.isZero() && amount.abs().gte(max.div(2));
          const title = `${date} · ${label} · ${row.eligible} known · ${row.missing} missing`;
          return (
            <Link
              key={date}
              className={sign + (strong ? " strong" : "")}
              style={style}
              aria-label={title}
              title={title}
              to={detailHref(data, {
                kind: "strategies",
                date,
                scope: "closed",
              })}
            >
              <span>
                {day}
                {row.missing ? " *" : ""}
              </span>
              <strong>
                {row.pnl === null
                  ? "?"
                  : amount.isZero()
                    ? "0"
                    : amount.gt(0)
                      ? "+"
                      : "−"}
              </strong>
            </Link>
          );
        })}
      </div>
      <p className="dashboard-muted">
        Select a day for closed trades. Darker cells reach at least half the
        month’s largest absolute daily result. * Missing P&amp;L. ? No known
        amounts.
      </p>
    </article>
  );
}
