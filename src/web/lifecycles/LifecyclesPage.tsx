import { formatMoney } from "../../shared/money.js";
import { useJson } from "../api.js";
import {
  BuildBadge,
  ErrorPanel,
  Loading,
  PageLinks,
  pageNumber,
  TableScroll,
} from "../components.js";
import { Link, navigate, useQuery } from "../navigation.js";
import { LifecycleListSchema } from "./api.js";
import { BuildAction } from "./BuildAction.js";
import {
  ConnectionQueue,
  useConnectionQueueView,
  useConnectionSelection,
} from "./ConnectionQueue.js";
import {
  CONNECTIONS_ANCHOR,
  pendingConnectionCount,
  plural,
} from "./connection-queue.js";
import { LifecycleIssues } from "./LifecycleIssues.js";
import "./lifecycles.css";
import { enumLabel } from "../labels.js";
export function LifecyclesPage() {
  const selection = useConnectionSelection();
  const queueView = useConnectionQueueView();
  const query = useQuery();
  const page = pageNumber(query.get("page"));
  const issuePage = pageNumber(query.get("issuePage"));
  const expected = query.get("expectedBuildId");
  const remote = useJson(
    `/api/lifecycles?page=${page}&issuePage=${issuePage}${expected ? `&expectedBuildId=${encodeURIComponent(expected)}` : ""}`,
    LifecycleListSchema,
  );
  const refresh = () => {
    if (expected || page !== 1 || issuePage !== 1)
      navigate("/lifecycles", { replace: true });
    else remote.reload();
  };
  if (remote.status === "loading")
    return <Loading label="Loading lifecycles…" />;
  if (!remote.data)
    return (
      <ErrorPanel
        message={remote.error?.message ?? "Unable to load lifecycles."}
        onRetry={expected ? refresh : remote.reload}
      />
    );
  const data = remote.data;
  const projection = data.lifecycles;
  const pending = pendingConnectionCount(data);
  const queue = (
    <ConnectionQueue
      selection={selection}
      view={queueView}
      data={data}
      onChanged={refresh}
    />
  );
  return (
    <section className="lifecycles">
      <h2>Trade lifecycles</h2>
      <p>
        Track holdings, assignments and covered calls from the first trade to
        the final close.
      </p>
      <BuildBadge buildId={data.buildId} stale={data.stale} />
      {(data.stale || data.rebuildRequired) && (
        <div className="error-panel">
          <p>
            {data.rebuildRequired
              ? "Rebuild the journal to view lifecycle results."
              : "Inputs changed. Rebuild to activate the latest decisions."}
          </p>
          <BuildAction onBuilt={refresh} />
        </div>
      )}
      {pending > 0 && (
        <p>
          <a
            href={`#${CONNECTIONS_ANCHOR}`}
            onClick={() =>
              queueView[1]((previous) => ({ ...previous, open: true }))
            }
          >
            {plural(pending, "trade connection")}{" "}
            {pending === 1 ? "needs" : "need"} review
          </a>{" "}
          · listed below the lifecycle table.
        </p>
      )}
      {projection && (
        <>
          <TableScroll label="Trade lifecycles">
            <table aria-label="Trade lifecycles">
              <thead>
                <tr>
                  <th>Lifecycle</th>
                  <th>Account</th>
                  <th>Stage</th>
                  <th>Position</th>
                  <th>Review</th>
                  <th>Broker P&amp;L</th>
                  <th>Reconstructed P&amp;L</th>
                </tr>
              </thead>
              <tbody>
                {(data.items ?? projection.lifecycles).map((l) => (
                  <tr key={l.id}>
                    <td>
                      <Link
                        to={`/lifecycles/${encodeURIComponent(l.id)}?expectedBuildId=${encodeURIComponent(data.buildId ?? "")}`}
                      >
                        {l.description || l.id}
                      </Link>
                    </td>
                    <td>{l.account}</td>
                    <td>{enumLabel(l.stage)}</td>
                    <td>{l.positions.length ? "Open" : "Closed"}</td>
                    <td>
                      {l.reasons.includes("PENDING_CALL_ATTACHMENT")
                        ? "Connection pending"
                        : l.status === "unresolved"
                          ? "Needs review"
                          : "Complete"}
                    </td>
                    <td>{formatMoney(l.brokerPnl, l.currency)}</td>
                    <td>{formatMoney(l.reconstructedPnl, l.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
          {data.total !== undefined && (
            <>
              <p>{plural(data.total, "lifecycle")}</p>
              <PageLinks
                page={page}
                pageSize={data.pageSize ?? 25}
                total={data.total}
                href={(n) =>
                  `/lifecycles?page=${n}${issuePage > 1 ? `&issuePage=${issuePage}` : ""}&expectedBuildId=${encodeURIComponent(data.buildId ?? "")}`
                }
              />
            </>
          )}
          {(data.total ?? projection.lifecycles.length) === 0 && (
            <p>
              No lifecycles yet. <Link to="/imports">Import trades</Link> to
              begin.
            </p>
          )}
          {queue}
          <h3>Wheel campaigns</h3>
          <p>
            Campaigns group independent cycles; they do not add trades to
            performance counts.
          </p>
          <ul>
            {projection.campaigns.map((c) => (
              <li key={c.id}>
                <Link
                  to={`/campaigns/${encodeURIComponent(c.id)}?expectedBuildId=${encodeURIComponent(data.buildId ?? "")}`}
                >
                  {c.name}
                </Link>{" "}
                · {plural(c.lifecycleIds.length, "cycle")}
              </li>
            ))}
          </ul>
          {data.issueTotal !== undefined && data.issueTotal > 25 && (
            <p>{plural(data.issueTotal, "lifecycle issue")}</p>
          )}
          <LifecycleIssues
            projection={projection}
            buildId={data.buildId ?? ""}
          />
          {data.issueTotal !== undefined && (
            <PageLinks
              label="Lifecycle issue pages"
              page={issuePage}
              pageSize={25}
              total={data.issueTotal}
              href={(n) =>
                `/lifecycles?page=${page}&issuePage=${n}&expectedBuildId=${encodeURIComponent(data.buildId ?? "")}`
              }
            />
          )}
        </>
      )}
    </section>
  );
}
