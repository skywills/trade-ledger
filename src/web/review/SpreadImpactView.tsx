import { formatMoney } from "../../shared/money.js";
import type { SpreadImpact } from "../../shared/spread-impact.js";
import { TableScroll } from "../components.js";
export function SpreadImpactView({ impact }: { impact: SpreadImpact }) {
  return (
    <section className="card" aria-label="Grouping preview">
      <h4>Before and after combining</h4>
      <p>
        All dates, by strategy. P&amp;L counts closed trades with known amounts.
        Missing results are shown separately. No changes have been saved.
      </p>
      {impact.map(({ account, currency, before, after, months }) => {
        const money = (v: string | null) => formatMoney(v, currency);
        const rows = [
          ["Strategies", before.strategies, after.strategies],
          ["Open or partially closed", before.open, after.open],
          ["Unresolved", before.unresolved, after.unresolved],
          ["Closed", before.closed, after.closed],
          ["Broker P&L", money(before.broker), money(after.broker)],
          ["Missing broker results", before.missing, after.missing],
          [
            "Reconstructed P&L",
            money(before.reconstructed),
            money(after.reconstructed),
          ],
          [
            "Missing reconstructed results",
            before.missingReconstructed,
            after.missingReconstructed,
          ],
          ["Single-leg sellers", before.singles, after.singles],
          ["Credit verticals", before.verticals, after.verticals],
        ];
        return (
          <div key={JSON.stringify([account, currency])}>
            <h4>
              {account} · {currency}
            </h4>
            <TableScroll label="Grouping impact">
              <table aria-label={`Preview ${account} ${currency}`}>
                <thead>
                  <tr>
                    <th>Measure</th>
                    <th>Before</th>
                    <th>After</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(([name, a, b]) => (
                    <tr key={name}>
                      <th scope="row">{name}</th>
                      <td>{a}</td>
                      <td>{a !== b ? <strong>{b}</strong> : b}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableScroll>
            {months.length > 0 && (
              <details>
                <summary>Changed closing months ({months.length})</summary>
                <ul>
                  {months.map(({ month, before: a, after: b }) => (
                    <li key={month}>
                      {month} · Closed {a.closed} → {b.closed} · Broker{" "}
                      {money(a.broker)} → {money(b.broker)} (missing {a.missing}{" "}
                      → {b.missing}) · Reconstructed {money(a.reconstructed)} →{" "}
                      {money(b.reconstructed)} (missing {a.missingReconstructed}{" "}
                      → {b.missingReconstructed})
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        );
      })}
    </section>
  );
}
