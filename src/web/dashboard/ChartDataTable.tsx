import { useState } from "react";
import { groupDigits, UNAVAILABLE } from "../../shared/money.js";
import { TableScroll } from "../components.js";
import type { ChartPoint } from "./chartModel.js";

const PAGE_SIZE = 25;
// The data table is the exact record behind the chart: grouped for
// reading, never rounded, so sub-minor-unit amounts stay visible.
const exact = (v: string | null) => (v === null ? UNAVAILABLE : groupDigits(v));

export function ChartDataTable({
  title,
  currency,
  points,
  categories,
  cumulative,
  selectLabel,
  onSelect,
}: {
  title: string;
  currency: string;
  points: readonly ChartPoint[];
  categories: boolean;
  cumulative: boolean;
  selectLabel: string;
  onSelect?: ((key: string) => void) | undefined;
}) {
  const [page, setPage] = useState(0);
  const pages = Math.ceil(points.length / PAGE_SIZE);
  const current = Math.min(page, Math.max(0, pages - 1));
  return (
    <div className="dashboard-chart-data">
      <TableScroll label={`${title} data scroll`}>
        <table aria-label={`${title} data`}>
          <thead>
            <tr>
              <th>{categories ? "Category" : "Period"}</th>
              <th>
                {cumulative ? "Running total" : "Value"} ({currency})
              </th>
              {cumulative && <th>Daily change ({currency})</th>}
              {onSelect && <th>Details</th>}
            </tr>
          </thead>
          <tbody>
            {points
              .slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE)
              .map((p) => (
                <tr key={p.key}>
                  <td>{p.label}</td>
                  <td>{exact(p.value)}</td>
                  {cumulative && <td>{exact(p.dailyChange ?? null)}</td>}
                  {onSelect && (
                    <td>
                      <button type="button" onClick={() => onSelect(p.key)}>
                        {selectLabel}
                      </button>
                    </td>
                  )}
                </tr>
              ))}
          </tbody>
        </table>
      </TableScroll>
      {pages > 1 && (
        <div className="dashboard-pagination">
          <button
            type="button"
            disabled={current === 0}
            onClick={() => setPage(current - 1)}
          >
            Previous values
          </button>
          <span>
            {current + 1} / {pages}
          </span>
          <button
            type="button"
            disabled={current + 1 >= pages}
            onClick={() => setPage(current + 1)}
          >
            Next values
          </button>
        </div>
      )}
    </div>
  );
}
