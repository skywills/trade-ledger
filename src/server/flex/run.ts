import type { Id } from "../../shared/domain.js";
import { discardImportPreviews, previewImport } from "../imports/service.js";
import type { Store } from "../storage/database.js";
import {
  type FlexClientOptions,
  type FlexFetchPhase,
  fetchFlexStatement,
} from "./client.js";
import { findImportBySha, findStagedFlexPreview } from "./repository.js";

export interface FlexRunInput {
  readonly store: Store;
  readonly token: string;
  readonly queryId: string;
  readonly timezone: string | null;
  readonly limitBytes: number;
  readonly now: Date;
  readonly signal: AbortSignal;
  readonly client: FlexClientOptions;
  readonly onProgress: (progress: string) => void;
}

export type FlexRunOutcome =
  | {
      readonly status: "staged";
      readonly message: string;
      readonly previewId: Id;
      readonly previewJson: string;
      readonly sha256: string;
      readonly byteSize: number;
    }
  | {
      readonly status: "duplicate";
      readonly message: string;
      readonly importId: Id;
      readonly sha256: string;
      readonly byteSize: number;
    };

const PHASE_PROGRESS: Readonly<Record<FlexFetchPhase, string>> = {
  requesting: "requesting statement",
  waiting: "waiting for IBKR",
  downloading: "downloading statement",
};

export const FLEX_MESSAGES = {
  duplicate:
    "Already imported: this statement is byte-identical to an existing import.",
  staged: "Statement fetched and staged. Review it, then confirm the import.",
  stagedWithErrors:
    "Statement fetched and staged, but it has errors that block the import. Review the preview.",
  unchanged:
    "Statement unchanged since the last fetch. The staged preview is still waiting for review.",
} as const;

/** `flex-1099104-20261230T101500Z.csv`: inert metadata, never a storage path. */
export function flexFilename(queryId: string, now: Date): string {
  const stamp = now
    .toISOString()
    .replace(/\.\d+Z$/, "Z")
    .replace(/[-:]/g, "");
  return `flex-${queryId}-${stamp}.csv`;
}

/**
 * One fetch: download the statement, stage it through the ordinary import
 * preview, and stop. Nothing is committed here; the user reviews and confirms
 * the staged preview in the normal import flow. A byte-identical statement is
 * reported instead of being staged again.
 */
export async function runFlexFetch(
  input: FlexRunInput,
): Promise<FlexRunOutcome> {
  const { store } = input;
  const statement = await fetchFlexStatement(
    {
      token: input.token,
      queryId: input.queryId,
      signal: input.signal,
      onProgress: (phase) => input.onProgress(PHASE_PROGRESS[phase]),
    },
    { ...input.client, maxStatementBytes: input.limitBytes },
  );
  input.onProgress("staging preview");
  const preview = await previewImport(
    store,
    {
      filename: flexFilename(input.queryId, input.now),
      bytes: statement.bytes,
      timezone: input.timezone,
    },
    { limitBytes: input.limitBytes, now: () => input.now },
  );
  const facts = {
    sha256: preview.hash,
    byteSize: statement.bytes.byteLength,
  };

  const importId = findImportBySha(store, preview.hash);
  if (importId !== null) {
    await discardImportPreviews(store, [preview.id]);
    return {
      status: "duplicate",
      message: FLEX_MESSAGES.duplicate,
      importId,
      ...facts,
    };
  }

  const earlier = findStagedFlexPreview(
    store,
    preview.hash,
    input.now.toISOString(),
  );
  if (earlier !== null) {
    await discardImportPreviews(store, [preview.id]);
    return {
      status: "staged",
      message: FLEX_MESSAGES.unchanged,
      ...earlier,
      ...facts,
    };
  }

  return {
    status: "staged",
    message: preview.committable
      ? FLEX_MESSAGES.staged
      : FLEX_MESSAGES.stagedWithErrors,
    previewId: preview.id,
    previewJson: JSON.stringify(preview),
    ...facts,
  };
}
