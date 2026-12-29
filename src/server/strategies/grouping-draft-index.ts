import type { Instrument } from "../../shared/domain.js";
import type { GroupingContext } from "./grouping-context.js";
import type { StrategyDraft } from "./projection.js";

interface DraftIndex {
  byKey: Map<string, Set<StrategyDraft>>;
  order: Map<StrategyDraft, number>;
}

// Each grouping context owns its map and drafts. Nothing from a completed
// build needs to be retained, or invalidated when another build adds legs.
type Drafts = GroupingContext["drafts"];
const indexes = new WeakMap<Drafts, DraftIndex>();
const owners = new WeakMap<StrategyDraft, DraftIndex>();

/**
 * `sameInstrument` matches by conid when both sides carry one, otherwise by
 * symbol (plus terms). Any draft that can hold exposure to an instrument
 * therefore has a leg with the same conid or the same symbol, so these keys
 * give an exact superset of the candidates.
 */
function keysOf(instrument: Instrument): string[] {
  const keys = [`s:${instrument.assetClass}:${instrument.symbol}`];
  if (instrument.conid !== null)
    keys.push(`c:${instrument.assetClass}:${instrument.conid}`);
  return keys;
}

export function indexLeg(draft: StrategyDraft, instrument: Instrument): void {
  const index = owners.get(draft);
  if (!index) return;
  for (const key of keysOf(instrument)) {
    const drafts = index.byKey.get(key) ?? new Set<StrategyDraft>();
    drafts.add(draft);
    index.byKey.set(key, drafts);
  }
}

/** Called in insertion order. Drafts created before the first lookup are
 * registered in a single pass when close matching starts. */
export function registerDraft(drafts: Drafts, draft: StrategyDraft): void {
  const index = indexes.get(drafts);
  if (!index) return;
  index.order.set(draft, index.order.size);
  owners.set(draft, index);
  for (const leg of draft.legs) indexLeg(draft, leg.instrument);
}

/**
 * Drafts that may hold the given instrument, in the context's draft order.
 * Close matching otherwise evaluates every draft for every close, which grows
 * quadratically with the journal. The index catches up incrementally with
 * drafts and legs added since the last call (legs are only added through
 * `addLeg`); it only ever over-includes, and callers still evaluate exposure
 * exactly, so results are unchanged.
 */
export function draftsHolding(
  context: GroupingContext,
  instrument: Instrument,
): StrategyDraft[] {
  let index = indexes.get(context.drafts);
  if (!index || index.order.size !== context.drafts.size) {
    index = { byKey: new Map(), order: new Map() };
    indexes.set(context.drafts, index);
    for (const draft of context.drafts.values())
      registerDraft(context.drafts, draft);
  }
  const holding = new Set<StrategyDraft>();
  for (const key of keysOf(instrument))
    for (const draft of index.byKey.get(key) ?? []) holding.add(draft);
  const order = index.order;
  // Drafts replaced in the context map are no longer candidates.
  return [...holding]
    .filter(
      (draft) => order.has(draft) && context.drafts.get(draft.id) === draft,
    )
    .sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
}
