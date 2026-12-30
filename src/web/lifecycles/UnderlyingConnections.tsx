import { lazy, Suspense, useMemo, useState } from "react";
import { ApplyRecommendedButton, ConnectionRow } from "./ConnectionRows.js";
import {
  type ConnectionData,
  type ConnectionSection,
  commonConnectionTargets,
} from "./connection-batch.js";
import {
  groupPlan,
  type PositionGroup,
  positionGroups,
} from "./connection-guidance.js";
import { plural, sectionAnchor } from "./connection-queue.js";
import type { ConnectionGroup } from "./connections.js";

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

export type ConnectionSelection = [
  Set<string>,
  (update: (previous: Set<string>) => Set<string>) => void,
];

function withKeys(
  previous: Set<string>,
  keys: string[],
  selected: boolean,
): Set<string> {
  const next = new Set(previous);
  for (const key of keys) {
    if (selected) next.add(key);
    else next.delete(key);
  }
  return next;
}

/** One underlying's pending connections; `visible` is the revealed subset. */
export function UnderlyingConnections({
  section,
  visible,
  selection,
  data,
  onChanged,
}: {
  section: ConnectionSection;
  visible: ConnectionGroup[];
  selection: ConnectionSelection;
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
  const shown = useMemo(() => new Set(visible.map((g) => g.key)), [visible]);
  const positions = useMemo(
    () =>
      section.groups.some(groupPlan) ? positionGroups(section, data) : null,
    [section, data],
  );
  const rows = (list: ConnectionGroup[]) => (
    <ul className="connection-selection-list">
      {list
        .filter((group) => shown.has(group.key))
        .map((group) => (
          <ConnectionRow
            key={group.key}
            group={group}
            data={data}
            checked={group.canReviewWhole && selected.has(group.key)}
            disabled={disabled}
            onToggle={(checked) =>
              setSelected((previous) =>
                withKeys(previous, [group.key], checked),
              )
            }
          />
        ))}
    </ul>
  );
  return (
    <section
      id={sectionAnchor(section)}
      className="connection-underlying"
      aria-label={`${section.underlying} connection reviews`}
    >
      <h4>
        {section.underlying}{" "}
        <span className="connection-count">
          {plural(section.groups.length, "connection")}
        </span>
      </h4>
      <p className="muted">
        Account {section.account} · {section.currency} · oldest first
        {visible.length < section.groups.length &&
          ` · showing ${visible.length} of ${section.groups.length}`}
      </p>
      <label className="connection-selection">
        <input
          type="checkbox"
          checked={allSelected}
          disabled={disabled || !eligible.length}
          onChange={(e) => {
            const checked = e.target.checked;
            setSelected((previous) =>
              withKeys(
                previous,
                eligible.map((g) => g.key),
                checked,
              ),
            );
          }}
        />
        Select all {section.underlying} connections
      </label>
      {positions
        ? positions
            .filter((position) => position.groups.some((g) => shown.has(g.key)))
            .map((position) => (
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
                setSelected((previous) => withKeys(previous, savedKeys, false));
              if (refresh) onChanged();
            }}
          />
        </Suspense>
      )}
    </section>
  );
}
