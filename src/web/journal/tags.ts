import {
  normalizeTag,
  StrategyTagsPayloadSchema,
  TAG_MAX_COUNT,
  TAG_MAX_LENGTH,
  type TradeTags,
} from "../../shared/trade-tags.js";

/** Tag editor state (no React, no I/O). */

export interface TagListDraft {
  /** Chips already added. */
  readonly values: readonly string[];
  /** Text typed into the box but not yet turned into a chip. */
  readonly pending: string;
}

export interface TagDraft {
  readonly setup: string;
  readonly mistakes: TagListDraft;
  readonly tags: TagListDraft;
}

export function draftOf(tags: TradeTags): TagDraft {
  return {
    setup: tags.setup ?? "",
    mistakes: { values: tags.mistakes, pending: "" },
    tags: { values: tags.tags, pending: "" },
  };
}

/** Splits typed text on commas into normalised labels, dropping blanks. */
export function splitLabels(text: string): string[] {
  return text.split(",").map(normalizeTag).filter(Boolean);
}

/** Adds the typed text as chips, skipping labels the list already has. */
export function commitPending(list: TagListDraft): TagListDraft {
  return {
    values: [...new Set([...list.values, ...splitLabels(list.pending)])],
    pending: "",
  };
}

export function removeLabel(list: TagListDraft, label: string): TagListDraft {
  return { ...list, values: list.values.filter((value) => value !== label) };
}

/** What a save would store: typed-but-unadded text counts as entered. */
export function draftLabels(draft: TagDraft): TradeTags {
  return {
    setup: normalizeTag(draft.setup) || null,
    mistakes: [...commitPending(draft.mistakes).values],
    tags: [...commitPending(draft.tags).values],
  };
}

export function sameLabels(a: TradeTags, b: TradeTags): boolean {
  const key = (labels: TradeTags) =>
    JSON.stringify([
      labels.setup,
      [...labels.mistakes].sort(),
      [...labels.tags].sort(),
    ]);
  return key(a) === key(b);
}

function tooLong(labels: readonly string[]): string | undefined {
  return labels.find((label) => label.length > TAG_MAX_LENGTH);
}

/**
 * Payload for the labels of one strategy. `supersedesId` names the decision
 * these labels replace, when there is one. Throws a message fit to show the
 * user.
 */
export function strategyTagsDecision(
  strategyId: string,
  labels: TradeTags,
  supersedesId: string | null,
  absorbedStrategyIds: readonly string[] = [],
) {
  if (strategyId === "") throw new Error("Select a strategy first.");
  const long = tooLong([
    ...(labels.setup === null ? [] : [labels.setup]),
    ...labels.mistakes,
    ...labels.tags,
  ]);
  if (long !== undefined)
    throw new Error(
      `“${long.slice(0, 20)}…” is too long. Keep each entry to ${TAG_MAX_LENGTH} characters.`,
    );
  if (labels.mistakes.length > TAG_MAX_COUNT)
    throw new Error(`Use at most ${TAG_MAX_COUNT} mistake categories.`);
  if (labels.tags.length > TAG_MAX_COUNT)
    throw new Error(`Use at most ${TAG_MAX_COUNT} tags.`);
  const payload = StrategyTagsPayloadSchema.safeParse({
    strategyId,
    ...(labels.setup === null ? {} : { setup: labels.setup }),
    mistakes: labels.mistakes,
    tags: labels.tags,
    ...(absorbedStrategyIds.length ? { absorbedStrategyIds } : {}),
  });
  if (!payload.success)
    throw new Error(
      payload.error.issues[0]?.message ?? "These tags cannot be saved.",
    );
  return {
    kind: "strategy_tags",
    sources: [],
    strategyIds: [strategyId],
    supersedesId,
    payload: payload.data,
  };
}
