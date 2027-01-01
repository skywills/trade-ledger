import { type ReactNode, useState } from "react";
import { formatMoney, UNAVAILABLE } from "../../shared/money.js";
import {
  EXPIRING_SOON_DAYS,
  expiryDistanceLabel,
  POSITION_COLUMNS,
  type PositionBoardGroup,
  type PositionBoardQuery,
  type PositionBoardResponse,
  PositionBoardResponseSchema,
  type PositionBoardRow,
  type PositionBoardTotals,
  type PositionSortKey,
  positionGroupTitle,
  positionWeekTag,
  type SortDirection,
  sortPositionRows,
} from "../../shared/positions.js";
import { ErrorPanel, Loading, Money, TableScroll } from "../components.js";
import { assetClassLabel } from "../labels.js";
import { Link } from "../navigation.js";
import { queryString, useResource } from "./api.js";
import { ExposurePanel } from "./Exposure.js";
import { contractLabel } from "./symbolLabel.js";

/** Use exactly this meaning: the journal never closes a position by date. */
const EXPIRED_FLAG = "Expired — no closing or expiry event imported";
const SOON_FLAG = `Expiring within ${EXPIRING_SOON_DAYS} days`;
const NONE = "—";
interface Sort {
  key: PositionSortKey;
  direction: SortDirection;
}

function Total({
  label,
  value,
  coverage,
  currency,
  note,
}: {
  label: string;
  value: string | null;
  coverage: { known: number; total: number };
  currency: string;
  note?: string;
}) {
  if (coverage.total === 0) return null;
  return (
    <span className="position-total">
      {`${label} `}
      <strong>{formatMoney(value, currency)}</strong>
      {coverage.known < coverage.total &&
        ` (${coverage.known} of ${coverage.total} known)`}
      {note && ` · ${note}`}
    </span>
  );
}

function GroupTotals({ totals }: { totals: PositionBoardTotals }) {
  const { currency } = totals;
  return (
    <p className="position-totals">
      <span className="position-total-currency">{currency}</span>
      <Total
        label="Premium received"
        value={totals.premiumReceived}
        coverage={totals.premiumCoverage}
        currency={currency}
      />
      <Total
        label="Cash-secured notional"
        value={totals.cashSecuredNotional}
        coverage={totals.notionalCoverage}
        currency={currency}
        note="not margin"
      />
      <Total
        label="Cost basis"
        value={totals.costBasis}
        coverage={totals.costBasisCoverage}
        currency={currency}
      />
    </p>
  );
}

function OpeningCash({ row }: { row: PositionBoardRow }) {
  if (row.side === "flat") return NONE;
  const shortOption = row.option && row.side === "short";
  const value = shortOption ? row.premiumReceived : row.costBasis;
  const { known, total } = row.basisCoverage;
  if (value === null)
    return (
      <>
        {UNAVAILABLE}
        <small className="position-sub">
          {`${known} of ${total} strategies known`}
        </small>
      </>
    );
  return (
    <>
      <Money value={value} currency={row.currency} />
      <small className="position-sub">
        {shortOption ? "premium received" : "cost basis"}
      </small>
    </>
  );
}

function Breakeven({ row }: { row: PositionBoardRow }) {
  if (row.breakevenStatus === "not_option") return NONE;
  if (row.breakevenStatus === "multi_leg")
    return (
      <span title="This contract is one leg of a multi-leg strategy, so a per-contract breakeven would mislead.">
        Multi-leg
      </span>
    );
  return row.breakeven === null
    ? UNAVAILABLE
    : formatMoney(row.breakeven, row.currency);
}

function Cell({ label, children }: { label: string; children: ReactNode }) {
  return (
    <td data-label={label}>
      <div className="position-cell">{children}</div>
    </td>
  );
}

function RowCells({
  row,
  buildId,
}: {
  row: PositionBoardRow;
  buildId: string | null;
}) {
  const { instrument } = row;
  const mixed = row.longQuantity !== "0" && row.shortQuantity !== "0";
  return (
    <>
      <Cell label="Contract">
        <strong>
          {contractLabel({
            ...instrument,
            underlying: instrument.underlying ?? instrument.symbol,
          })}
        </strong>
        <small className="position-sub">
          {assetClassLabel(instrument.assetClass)}
        </small>
        {row.expired && (
          <span className="position-flag position-flag-expired">
            {EXPIRED_FLAG}
          </span>
        )}
        {row.expiringSoon && (
          <span className="position-flag position-flag-soon">{SOON_FLAG}</span>
        )}
      </Cell>
      <Cell label="Account">{`${row.account} · ${row.currency}`}</Cell>
      <Cell label="Net quantity">
        {row.netQuantity}
        <small className="position-sub">
          {mixed
            ? `long ${row.longQuantity} / short ${row.shortQuantity}`
            : row.side}
        </small>
      </Cell>
      <Cell label="Premium / cost basis">
        <OpeningCash row={row} />
      </Cell>
      <Cell label="Expiry">
        {row.expiry === null || row.daysToExpiry === null ? (
          NONE
        ) : (
          <>
            {row.expiry}
            <small className="position-sub">
              {expiryDistanceLabel(row.daysToExpiry)}
            </small>
          </>
        )}
      </Cell>
      <Cell label="Breakeven (per contract)">
        <Breakeven row={row} />
      </Cell>
      <Cell label="Cash-secured notional">
        {row.shortPut ? (
          <Money value={row.cashSecuredNotional} currency={row.currency} />
        ) : (
          NONE
        )}
      </Cell>
      <Cell label="Strategies">
        <ul className="position-strategies">
          {row.strategies.map((s) => (
            <li key={s.id}>
              <Link
                to={`/strategies/${encodeURIComponent(s.id)}?expectedBuildId=${encodeURIComponent(buildId ?? "")}`}
              >
                {s.description || s.id}
              </Link>
            </li>
          ))}
        </ul>
      </Cell>
    </>
  );
}

const GROUP_SIZE = 10;
function GroupTable({
  initiallyOpen,
  group,
  rows,
  data,
  sort,
  onSort,
}: {
  initiallyOpen: boolean;
  group: PositionBoardGroup;
  rows: PositionBoardRow[];
  data: PositionBoardResponse;
  sort: Sort;
  onSort: (key: PositionSortKey) => void;
}) {
  const [expanded, setExpanded] = useState(initiallyOpen);
  const [limit, setLimit] = useState(GROUP_SIZE);
  const title = positionGroupTitle(group);
  const tag = positionWeekTag(group, data.asOf);
  return (
    <section className="position-group">
      <div className="position-group-heading">
        <h4>
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? "▾" : "▸"} {title}
          </button>
          {tag && <span className="position-week-tag">{tag}</span>}
        </h4>
        <span className="dashboard-unit">
          {group.positions} {group.positions === 1 ? "contract" : "contracts"}
          {group.expired > 0 && ` · ${group.expired} expired`}
        </span>
      </div>
      {expanded && (
        <>
          {group.totals.map((t) => (
            <GroupTotals key={t.currency} totals={t} />
          ))}
          <TableScroll label={`${title} positions scroll`}>
            <table aria-label={`${title} positions`}>
              <thead>
                <tr>
                  {POSITION_COLUMNS.map((c) => (
                    <th
                      key={c.key}
                      aria-sort={
                        sort.key !== c.key
                          ? "none"
                          : sort.direction === "asc"
                            ? "ascending"
                            : "descending"
                      }
                    >
                      <button
                        className="dashboard-sort"
                        type="button"
                        onClick={() => onSort(c.key)}
                      >
                        {c.label} <span aria-hidden="true">↕</span>
                      </button>
                    </th>
                  ))}
                  <th>Strategies</th>
                </tr>
              </thead>
              <tbody>
                {rows.slice(0, limit).map((row) => (
                  <tr
                    key={row.key}
                    className={
                      row.expired
                        ? "position-row-expired"
                        : row.expiringSoon
                          ? "position-row-soon"
                          : undefined
                    }
                  >
                    <RowCells row={row} buildId={data.buildId} />
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
          {rows.length > GROUP_SIZE && (
            <div className="action-row">
              <span role="status">
                Showing {Math.min(limit, rows.length)} of {rows.length}{" "}
                contracts
              </span>
              {limit < rows.length && (
                <button
                  type="button"
                  onClick={() => setLimit(limit + GROUP_SIZE)}
                >
                  Show more contracts
                </button>
              )}
              {limit > GROUP_SIZE && (
                <button type="button" onClick={() => setLimit(GROUP_SIZE)}>
                  Show fewer contracts
                </button>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}

/** The board for an already loaded response; renders nothing when empty. */
export function PositionBoardView({
  data,
  ignoredFilters = [],
  refreshing = false,
}: {
  data: PositionBoardResponse;
  /** Labels of active page filters the board cannot apply. */
  ignoredFilters?: readonly string[];
  refreshing?: boolean;
}) {
  const [sort, setSort] = useState<Sort>({ key: "expiry", direction: "asc" });
  const unattributed = data.unresolvedCount + data.unscopedUnresolvedCount;
  if (!data.rows.length && !unattributed) return null;
  const nearest = data.groups
    .filter((g) => g.weekEnd && g.weekEnd >= data.asOf)
    .slice(0, 2);
  if (!nearest.length) nearest.push(...data.groups.slice(-1));
  const sorted = sortPositionRows(data.rows, sort.key, sort.direction);
  const onSort = (key: PositionSortKey) =>
    setSort((s) => ({
      key,
      direction: s.key === key && s.direction === "asc" ? "desc" : "asc",
    }));
  return (
    <article
      className={`dashboard-panel position-board${refreshing ? " dashboard-refreshing" : ""}`}
      aria-busy={refreshing}
      aria-label="Expiry and risk board"
    >
      <div className="dashboard-panel-heading">
        <h3>Expiry and risk board</h3>
        <span className="dashboard-unit">
          {data.rows.length} {data.rows.length === 1 ? "contract" : "contracts"}{" "}
          · as of {data.asOf}
        </span>
      </div>
      {(data.expiredCount > 0 || data.expiringSoonCount > 0) && (
        <p className="position-summary">
          {data.expiredCount > 0 && (
            <span className="position-flag position-flag-expired">
              {data.expiredCount} × {EXPIRED_FLAG}
            </span>
          )}
          {data.expiringSoonCount > 0 && (
            <span className="position-flag position-flag-soon">
              {data.expiringSoonCount} × {SOON_FLAG}
            </span>
          )}
        </p>
      )}
      <p className="dashboard-muted">
        One row per account and contract, from imported fills. Premium and cost
        basis are opening net cash for the quantity still held. Breakeven is for
        that contract alone; cash-secured notional is strike × multiplier ×
        quantity for short puts, not a margin requirement. No live prices.
      </p>
      {unattributed > 0 && (
        <p className="dashboard-muted">
          {unattributed === 1
            ? "1 holding could not be attributed to one account and contract and is listed only under Holdings."
            : `${unattributed} holdings could not be attributed to one account and contract and are listed only under Holdings.`}
        </p>
      )}
      {ignoredFilters.length > 0 && (
        <p className="dashboard-muted">
          The board does not apply these filters: {ignoredFilters.join(", ")}.
        </p>
      )}
      {data.rows.length > 0 && (
        <div className="position-sort-controls">
          <label>
            Sort contracts by
            <select
              value={sort.key}
              onChange={(e) =>
                setSort({
                  key: e.target.value as PositionSortKey,
                  direction: "asc",
                })
              }
            >
              {POSITION_COLUMNS.map((c) => (
                <option key={c.key} value={c.key}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
          <button type="button" onClick={() => onSort(sort.key)}>
            {sort.direction === "asc" ? "Ascending" : "Descending"}
          </button>
        </div>
      )}
      {data.groups.map((group) => (
        <GroupTable
          key={JSON.stringify([data.buildId, data.filters, group.key])}
          initiallyOpen={
            data.rows.length <= GROUP_SIZE || nearest.includes(group)
          }
          group={group}
          rows={sorted.filter((r) => r.expiryWeek === group.key)}
          data={data}
          sort={sort}
          onSort={onSort}
        />
      ))}
    </article>
  );
}

/** Expiry and risk board for the Open Positions page. */
export function PositionBoard({
  query,
  ignoredFilters,
}: {
  query: PositionBoardQuery;
  ignoredFilters?: readonly string[];
}) {
  const remote = useResource(
    `/api/positions/board?${queryString(query)}`,
    PositionBoardResponseSchema,
  );
  if (remote.status === "loading")
    return <Loading label="Loading position board…" />;
  if (remote.status === "error")
    // A changed build is reported, with its refresh action, by Holdings below.
    return remote.error?.code === "ANALYTICS_BUILD_CHANGED" ? (
      <p className="dashboard-muted" role="status">
        The expiry and risk board is waiting for refreshed analytics.
      </p>
    ) : (
      <ErrorPanel
        message={remote.error?.message ?? "Could not load the position board."}
        onRetry={remote.reload}
      />
    );
  if (!remote.data) return null;
  return (
    <>
      {!remote.refreshing &&
        remote.data.exposure?.map((data) => (
          <ExposurePanel
            key={JSON.stringify([
              data.currency,
              remote.data?.filters.account,
              remote.data?.buildId,
            ])}
            data={data}
            account={remote.data?.filters.account}
            buildId={remote.data?.buildId ?? null}
          />
        ))}
      <PositionBoardView
        data={remote.data}
        refreshing={remote.refreshing}
        {...(ignoredFilters ? { ignoredFilters } : {})}
      />
    </>
  );
}
