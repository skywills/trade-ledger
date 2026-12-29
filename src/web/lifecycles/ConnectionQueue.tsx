import { lazy, Suspense, useMemo, useState } from "react";
import { ApplyRecommendedButton, ConnectionRow } from "./ConnectionRows.js";
import {
  type ConnectionData,
  type ConnectionSection,
  commonConnectionTargets,
  connectionSections,
} from "./connection-batch.js";
import {
  groupPlan,
  type PositionGroup,
  positionGroups,
} from "./connection-guidance.js";
import type { ConnectionGroup } from "./connections.js";
import "./connections.css";

const BatchConnectionDialog = lazy(() =>
  import("./BatchConnectionDialog.js").then((m) => ({
    default: m.BatchConnectionDialog,
  })),
);

const ApplyRecommendedDialog = lazy(() =>
  import("./ApplyRecommendedDialog.js").then((m) => ({
    default: m.ApplyRecommendedDialog,
  })),
);

export function useConnectionSelection() {
  return useState<Set<string>>(new Set());
}
type Selection = ReturnType<typeof useConnectionSelection>;

function UnderlyingConnections({
  section,
  selection,
  data,
  onChanged,
}: {
  section: ConnectionSection;
  selection: Selection;
  data: ConnectionData;
  onChanged: () => void;
}) {
  const [selected, setSelected] = selection;
  const [applying, setApplying] = useState<PositionGroup | null>(null);
  const [mode, setMode] = useState<"connect" | "separate" | null>(null);
  const eligible = section.groups.filter((g) => g.canReviewWhole);
  const groups = eligible.filter((g) => selected.has(g.key));
  const allSelected =
    eligible.length > 0 && eligible.every((g) => selected.has(g.key));
  const disabled = data.stale || data.rebuildRequired || !data.buildId;
  const candidates = commonConnectionTargets(groups);
  const positions = useMemo(
    () =>
      section.groups.some(groupPlan) ? positionGroups(section, data) : null,
    [section, data],
  );
  const toggle = (key: string, checked: boolean) =>
    setSelected((previous) => {
      const next = new Set(previous);
      if (checked) next.add(key);
      else next.delete(key);
      return next;
    });
  const rows = (list: ConnectionGroup[]) => (
    <ul className="connection-selection-list">
      {list.map((group) => (
        <ConnectionRow
          key={group.key}
          group={group}
          data={data}
          checked={group.canReviewWhole && selected.has(group.key)}
          disabled={disabled}
          onToggle={(checked) => toggle(group.key, checked)}
        />
      ))}
    </ul>
  );
  return (
    <section
      className="connection-underlying"
      aria-label={`${section.underlying} connection reviews`}
    >
      <h4>
        {section.underlying}{" "}
        <span className="connection-count">
          {section.groups.length} connections
        </span>
      </h4>
      <p className="muted">
        Account {section.account} · {section.currency} · oldest first
      </p>
      <label className="connection-selection">
        <input
          type="checkbox"
          checked={allSelected}
          disabled={disabled || !eligible.length}
          onChange={(e) => {
            const checked = e.target.checked;
            setSelected((previous) => {
              const next = new Set(previous);
              for (const group of eligible) {
                if (checked) next.add(group.key);
                else next.delete(group.key);
              }
              return next;
            });
          }}
        />
        Select all {section.underlying} connections
      </label>
      {positions
        ? positions.map((position) => (
            <div
              key={position.lifecycleId ?? "choice"}
              className="connection-position"
            >
              <h5>{position.title}</h5>
              {rows(position.groups)}
              <ApplyRecommendedButton
                position={position}
                data={data}
                disabled={disabled}
                onApply={() => setApplying(position)}
              />
            </div>
          ))
        : rows(section.groups)}
      <p className="muted">
        {groups.length} selected. Include earlier related connections when
        connecting calls to the same share lifecycle.
      </p>
      {!!groups.length && !candidates.length && (
        <p className="muted">
          These connections have no common eligible share lifecycle. Choose a
          smaller selection or review them individually.
        </p>
      )}
      <div className="connection-card-actions">
        <button
          type="button"
          className="primary"
          disabled={disabled || !groups.length || !candidates.length}
          onClick={() => setMode("connect")}
        >
          Connect selected
        </button>
        <button
          type="button"
          className="secondary"
          disabled={disabled || !groups.length}
          onClick={() => setMode("separate")}
        >
          Keep selected separate
        </button>
      </div>
      {applying && (
        <Suspense fallback={<p role="status">Loading connection review…</p>}>
          <ApplyRecommendedDialog
            data={data}
            position={applying}
            onDismiss={(refresh) => {
              setApplying(null);
              if (refresh) onChanged();
            }}
          />
        </Suspense>
      )}
      {mode && (
        <Suspense fallback={<p role="status">Loading connection review…</p>}>
          <BatchConnectionDialog
            data={data}
            groups={groups}
            separate={mode === "separate"}
            onDismiss={(refresh, savedKeys) => {
              setMode(null);
              if (savedKeys.length)
                setSelected((previous) => {
                  const next = new Set(previous);
                  for (const key of savedKeys) next.delete(key);
                  return next;
                });
              if (refresh) onChanged();
            }}
          />
        </Suspense>
      )}
    </section>
  );
}

export function ConnectionQueue({
  data,
  selection,
  onChanged = () => {},
}: {
  data: ConnectionData;
  selection?: Selection;
  onChanged?: () => void;
}) {
  const localSelection = useConnectionSelection();
  const [shown, setShown] = useState(10);
  const sections = useMemo(() => connectionSections(data), [data]);
  if (!sections.length) return null;
  const groups = sections.flatMap((s) => s.groups);
  const affected = new Set(groups.flatMap((g) => g.affectedIds)).size;
  return (
    <section
      className="connection-queue"
      aria-label="Trade connections to review"
    >
      <span className="connection-eyebrow">TRADE CONNECTIONS</span>
      <h3>
        {groups.length}{" "}
        {groups.length === 1 ? "connection needs" : "connections need"} review ·
        affects {affected} lifecycles
      </h3>
      <p className="muted">
        Select connections for one underlying and resolve them together, oldest
        first.
      </p>
      <p className="muted">
        A share position covers one short call per 100 shares at a time. Calls
        are connected oldest first; a call sold while the shares were already
        covering another call, or kept open after the shares were sold, is kept
        separate.
      </p>
      {sections.slice(0, shown).map((section) => (
        <UnderlyingConnections
          key={`${data.buildId}:${section.key}`}
          selection={selection ?? localSelection}
          section={section}
          data={data}
          onChanged={onChanged}
        />
      ))}
      {sections.length > shown && (
        <button type="button" onClick={() => setShown((n) => n + 10)}>
          Show more connection groups ({sections.length - shown} remaining)
        </button>
      )}
    </section>
  );
}
