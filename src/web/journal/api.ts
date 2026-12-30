import { z } from "zod";
import { listEnvelopeSchema } from "../../shared/api.js";
import {
  EMPTY_TAG_VOCABULARY,
  NO_TRADE_TAGS,
  TagVocabularySchema,
  TradeTagsSchema,
} from "../../shared/trade-tags.js";
import { StrategySchema } from "../api.js";

/** A journal row: a strategy plus what the list needs to filter and flag it. */
export const JournalRowSchema = StrategySchema.extend({
  underlyings: z.array(z.string()).default([]),
  reviewReason: z.string().nullable().default(null),
  tags: TradeTagsSchema.default(NO_TRADE_TAGS),
});
export type JournalRow = z.infer<typeof JournalRowSchema>;

/** The journal page envelope with the choices offered by its filters. */
export const JournalViewEnvelope = listEnvelopeSchema(JournalRowSchema).extend({
  currencies: z.array(z.string()),
  types: z.array(z.string()).default([]),
  underlyings: z.array(z.string()).default([]),
  unresolved: z.number().int().nonnegative().default(0),
  tagChoices: TagVocabularySchema.default(EMPTY_TAG_VOCABULARY),
});

/** One strategy's labels with the vocabulary already in use. */
export const StrategyTagsResponseSchema = z.object({
  strategyId: z.string(),
  decisionId: z.string().nullable(),
  tags: TradeTagsSchema,
  vocabulary: TagVocabularySchema,
  absorbedStrategyIds: z.array(z.string()).optional(),
});
export type StrategyTagsResponse = z.infer<typeof StrategyTagsResponseSchema>;
