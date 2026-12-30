import { z } from "zod";

/**
 * Per-trade labels: one setup, any number of mistake categories and free
 * tags. The vocabulary and limits match the period review's `mistake` and
 * `tags` fields so the same words can be used in both places.
 */

export const TAG_MAX_LENGTH = 60;
export const TAG_MAX_COUNT = 20;
/** Upper bound on the raw list, before blanks and duplicates are removed. */
const RAW_LIST_LIMIT = 200;

/** Group key and filter value for trades that carry no label of a kind. */
export const UNTAGGED_KEY = "__untagged__";

export type TagDimension = "tag" | "setup" | "mistake";

export const TAG_DIMENSION_LABEL: Record<TagDimension, string> = {
  tag: "Tag",
  setup: "Setup",
  mistake: "Mistake category",
};

export const UNTAGGED_LABEL: Record<TagDimension, string> = {
  tag: "Untagged",
  setup: "No setup",
  mistake: "No mistake recorded",
};

/** Trimmed, single-spaced and lower-cased, so "FOMO " and "fomo" are one tag. */
export function normalizeTag(raw: string): string {
  return raw.trim().replace(/\s+/g, " ").toLowerCase();
}

function distinct(values: readonly string[]): string[] {
  return [...new Set(values)];
}

export const TagLabelSchema = z
  .string()
  .transform(normalizeTag)
  .pipe(
    z
      .string()
      .min(1, "A tag cannot be empty.")
      .max(TAG_MAX_LENGTH, `A tag can be at most ${TAG_MAX_LENGTH} characters.`)
      .refine((tag) => tag !== UNTAGGED_KEY, "That tag name is reserved."),
  );

export const TagListSchema = z
  .array(TagLabelSchema)
  .max(RAW_LIST_LIMIT)
  .transform(distinct)
  .pipe(
    z
      .array(z.string())
      .max(TAG_MAX_COUNT, `Use at most ${TAG_MAX_COUNT} entries.`),
  );

export const StrategyTagsPayloadSchema = z.object({
  strategyId: z.string().min(1),
  setup: TagLabelSchema.optional(),
  mistakes: TagListSchema,
  tags: TagListSchema,
  /** Combined-in strategies whose labels the saved set was seeded with. */
  absorbedStrategyIds: z
    .array(z.string().min(1))
    .max(RAW_LIST_LIMIT)
    .optional(),
});
export type StrategyTagsPayload = z.infer<typeof StrategyTagsPayloadSchema>;

/** The labels in effect for one trade. */
export const TradeTagsSchema = z.object({
  setup: z.string().nullable(),
  mistakes: z.array(z.string()),
  tags: z.array(z.string()),
});
export type TradeTags = z.infer<typeof TradeTagsSchema>;

export const NO_TRADE_TAGS: TradeTags = { setup: null, mistakes: [], tags: [] };

/** Every label already in use, for autocomplete and filter choices. */
export const TagVocabularySchema = z.object({
  setups: z.array(z.string()),
  mistakes: z.array(z.string()),
  tags: z.array(z.string()),
});
export type TagVocabulary = z.infer<typeof TagVocabularySchema>;

export const EMPTY_TAG_VOCABULARY: TagVocabulary = {
  setups: [],
  mistakes: [],
  tags: [],
};

/** Sorted distinct labels across a set of trades. */
export function tagVocabulary(entries: Iterable<TradeTags>): TagVocabulary {
  const setups = new Set<string>();
  const mistakes = new Set<string>();
  const tags = new Set<string>();
  for (const entry of entries) {
    if (entry.setup !== null) setups.add(entry.setup);
    for (const mistake of entry.mistakes) mistakes.add(mistake);
    for (const tag of entry.tags) tags.add(tag);
  }
  return {
    setups: [...setups].sort(),
    mistakes: [...mistakes].sort(),
    tags: [...tags].sort(),
  };
}

/** Every label on a trade, whatever its kind. */
export function allLabels(entry: TradeTags): string[] {
  return distinct([
    ...(entry.setup === null ? [] : [entry.setup]),
    ...entry.mistakes,
    ...entry.tags,
  ]);
}

export function hasAnyLabel(entry: TradeTags): boolean {
  return (
    entry.setup !== null || entry.mistakes.length > 0 || entry.tags.length > 0
  );
}
