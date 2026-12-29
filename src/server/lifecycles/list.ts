import type { PageParams } from "../../shared/api.js";
import type { Issue, SourceRef } from "../../shared/domain.js";
import type { LifecycleProjection } from "../../shared/lifecycles.js";
import { checkBuild } from "../analytics/details.js";
import { activeBuildMeta } from "../builds/service.js";
import { decisionWatermark } from "../decisions/service.js";
import type { Store } from "../storage/database.js";

// Page rows travel separately. Retain complete evidence for pending connections
// and issue owners, even when the owner isn't on the visible page.
export function lifecycleContext(
  p: LifecycleProjection,
  keys: Set<string>,
  reviewIssues: readonly Issue[],
  relatedId?: string,
  strategyId?: string,
): LifecycleProjection {
  const ids = new Set<string>();
  const related = relatedId
    ? p.lifecycles.find((l) => l.id === relatedId)
    : undefined;
  if (related || strategyId)
    for (const l of p.lifecycles) {
      if (strategyId && l.componentIds.includes(strategyId)) ids.add(l.id);
      if (
        related &&
        l.account === related.account &&
        l.currency === related.currency &&
        l.underlyingKey === related.underlyingKey
      )
        ids.add(l.id);
    }
  const refs = new Set<string>();
  const row = (s: SourceRef) => JSON.stringify([s.importId, s.rowNumber]);
  const allocations = new Set<string>();
  const campaign = "lifecycle:campaign-conflict:";
  const conservation = "lifecycle:conservation:";
  for (const issue of reviewIssues) {
    if (issue.code === "PENDING_CALL_ATTACHMENT") continue;
    for (const owner of issue.reconciliation?.owners ?? [])
      if (owner.kind === "lifecycle") ids.add(owner.id);
    if (issue.key.startsWith(campaign))
      ids.add(issue.key.slice(campaign.length));
    if (issue.key.startsWith(conservation))
      allocations.add(issue.key.slice(conservation.length));
    for (const s of issue.sources) refs.add(row(s));
  }
  if (!strategyId) {
    for (const suggestion of p.suggestions)
      for (const id of suggestion.candidateLifecycleIds) ids.add(id);
    for (const m of p.members) {
      const a = m.allocation;
      if (
        keys.has(a.executionKey) ||
        (refs.size && m.sources.some((s) => refs.has(row(s)))) ||
        (allocations.size &&
          allocations.has(
            JSON.stringify([a.strategyId, a.executionKey, a.role]),
          ))
      )
        ids.add(m.lifecycleId);
    }
  }
  return {
    ...p,
    lifecycles: p.lifecycles.filter((l) => ids.has(l.id)),
    members: strategyId ? [] : p.members.filter((m) => ids.has(m.lifecycleId)),
    valuations: [],
    suggestions: strategyId ? [] : p.suggestions,
    issues: reviewIssues.length ? p.issues : [],
    campaigns: strategyId || relatedId ? [] : p.campaigns,
  };
}

// A page with no cross-cycle review evidence can be read directly from the
// retained views. Keep count, page, campaign and build metadata on one snapshot.
export function readSimplePage(
  store: Store,
  page: PageParams,
  expected?: string,
) {
  return store.db.transaction(() => {
    const db = store.db;
    const active = activeBuildMeta(store);
    checkBuild(active, expected);
    const id = active.buildId;
    if (!id) return;
    const ledgerId = db
      .prepare(`SELECT b.ledger_build_id FROM builds b
 JOIN ledger_builds l ON l.id=b.ledger_build_id
 JOIN lifecycle_projection_views p ON p.build_id=b.id
 WHERE b.id=? AND json_array_length(p.projection_json,'$.suggestions')=0
 AND json_array_length(p.projection_json,'$.issues')=0 AND json_extract(p.projection_json,'$.version')=1`)
      .pluck()
      .get(id);
    if (typeof ledgerId !== "string") return;
    const total = Number(
      db
        .prepare("SELECT COUNT(*) FROM lifecycle_views WHERE build_id=?")
        .pluck()
        .get(id),
    );
    const offset = (page.page - 1) * page.pageSize;
    const items =
      offset >= total
        ? []
        : db
            .prepare(
              "SELECT view_json FROM lifecycle_views WHERE build_id=? ORDER BY lifecycle_id LIMIT ? OFFSET ?",
            )
            .pluck()
            .all(id, page.pageSize, offset)
            .map((r) => JSON.parse(String(r)));
    const campaigns = db
      .prepare(
        "SELECT view_json FROM campaign_views WHERE build_id=? ORDER BY campaign_id",
      )
      .pluck()
      .all(id)
      .map((r) => JSON.parse(String(r)));
    return {
      ...active,
      ...page,
      total,
      items,
      ledgerId,
      generatedAt: new Date().toISOString(),
      watermark: decisionWatermark(store),
      rebuildRequired: false,
      connectionExecutions: [],
      lifecycles: {
        version: 1,
        campaigns,
        lifecycles: [],
        members: [],
        suggestions: [],
        issues: [],
        valuations: [],
      },
    };
  })();
}
