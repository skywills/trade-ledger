import type { GroupRow } from "../../shared/analytics.js";
import type { Strategy } from "../../shared/domain.js";
import {
  normalizeTag,
  type TagDimension,
  type TagVocabulary,
  type TradeTags,
  UNTAGGED_KEY,
  UNTAGGED_LABEL,
} from "../../shared/trade-tags.js";
import type { AnalyticsSnapshot } from "./snapshot.js";

/**
 * A snapshot that also carries the per-strategy tags retained at the build's
 * decision watermark. `strategyTags` is absent when the caller did not read
 * them; tag analytics are then unavailable rather than reported as untagged.
 */
export type TaggedSnapshot = AnalyticsSnapshot & {
  strategyTags?: ReadonlyMap<string, TradeTags> | undefined;
};

/** Labels of one analytics unit. A lifecycle can carry several setups. */
export interface UnitTags {
  setups: readonly string[];
  mistakes: readonly string[];
  tags: readonly string[];
}
export type UnitTagIndex = ReadonlyMap<string, UnitTags>;

const NO_UNIT_TAGS: UnitTags = { setups: [], mistakes: [], tags: [] };

function union(parts: readonly TradeTags[]): UnitTags {
  const distinct = (values: string[]) => [...new Set(values)].sort();
  return {
    setups: distinct(parts.flatMap((p) => (p.setup === null ? [] : [p.setup]))),
    mistakes: distinct(parts.flatMap((p) => p.mistakes)),
    tags: distinct(parts.flatMap((p) => p.tags)),
  };
}

/**
 * Tags per analytics unit. In strategy mode a unit is the strategy itself. In
 * lifecycle mode a lifecycle inherits the union of its component strategies'
 * tags, so one lifecycle can sit in several tag groups at once.
 */
export function unitTagIndex(
  strategyTags: ReadonlyMap<string, TradeTags>,
  lifecycles?: readonly { id: string; componentIds: readonly string[] }[],
): UnitTagIndex {
  const index = new Map<string, UnitTags>();
  if (lifecycles === undefined) {
    for (const [id, tags] of strategyTags) index.set(id, union([tags]));
    return index;
  }
  for (const cycle of lifecycles) {
    const parts = cycle.componentIds.flatMap((id) => {
      const tags = strategyTags.get(id);
      return tags === undefined ? [] : [tags];
    });
    if (parts.length > 0) index.set(cycle.id, union(parts));
  }
  return index;
}

const FIELD = {
  tag: "tags",
  setup: "setups",
  mistake: "mistakes",
} as const satisfies Record<TagDimension, keyof UnitTags>;

export function unitLabels(
  index: UnitTagIndex | undefined,
  unitId: string,
  dimension: TagDimension,
): readonly string[] {
  return (index?.get(unitId) ?? NO_UNIT_TAGS)[FIELD[dimension]];
}

export interface TagFilters {
  tag?: string | undefined;
  setup?: string | undefined;
  mistake?: string | undefined;
}
const DIMENSIONS = ["tag", "setup", "mistake"] as const;

export function hasTagFilter(filters: TagFilters): boolean {
  return DIMENSIONS.some((dimension) => Boolean(filters[dimension]));
}

/** Filter values in the stored form; the untagged key passes through. */
export function normalizeTagFilters(filters: TagFilters): TagFilters {
  return Object.fromEntries(
    DIMENSIONS.flatMap((dimension) => {
      const value = filters[dimension];
      return value ? [[dimension, normalizeTag(value)]] : [];
    }),
  );
}

/** True when a unit passes every tag filter; the untagged key selects units with no label. */
export function matchesTagFilters(
  index: UnitTagIndex | undefined,
  unitId: string,
  filters: TagFilters,
): boolean {
  return DIMENSIONS.every((dimension) => {
    const wanted = filters[dimension];
    if (!wanted) return true;
    const labels = unitLabels(index, unitId, dimension);
    return wanted === UNTAGGED_KEY
      ? labels.length === 0
      : labels.includes(wanted);
  });
}

/** Labels used by the given units, for the filter choices. */
export function unitVocabulary(
  index: UnitTagIndex,
  unitIds: Iterable<string>,
): TagVocabulary {
  const sets = { setups: new Set<string>(), mistakes: new Set<string>() };
  const tags = new Set<string>();
  for (const id of unitIds) {
    const unit = index.get(id);
    if (unit === undefined) continue;
    for (const value of unit.setups) sets.setups.add(value);
    for (const value of unit.mistakes) sets.mistakes.add(value);
    for (const value of unit.tags) tags.add(value);
  }
  return {
    setups: [...sets.setups].sort(),
    mistakes: [...sets.mistakes].sort(),
    tags: [...tags].sort(),
  };
}

/**
 * Groups closed units by one tag dimension. A unit with several labels is
 * counted in each of their groups, so the groups overlap and do not sum to
 * the total; units without a label form the untagged group.
 */
export function tagBreakdown(
  closed: readonly Strategy[],
  index: UnitTagIndex,
  dimension: TagDimension,
  summarize: (key: string, label: string, rows: Strategy[]) => GroupRow,
): GroupRow[] {
  const groups = new Map<string, Strategy[]>();
  for (const unit of closed) {
    const labels = unitLabels(index, unit.id, dimension);
    const keys = labels.length
      ? labels.map((label) => `value:${label}`)
      : [UNTAGGED_KEY];
    for (const key of keys) groups.set(key, [...(groups.get(key) ?? []), unit]);
  }
  return [...groups].map(([key, rows]) =>
    summarize(
      key,
      key === UNTAGGED_KEY
        ? UNTAGGED_LABEL[dimension]
        : key.replace(/^value:/, ""),
      rows,
    ),
  );
}
