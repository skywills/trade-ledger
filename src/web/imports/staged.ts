import type { FlexStagedPreview } from "./flex-api.js";
import {
  type ScopedImportPreview,
  ScopedImportPreviewSchema,
} from "./preview.js";

/**
 * A statement fetched from IBKR and staged on the server, shown in the same
 * preview UI as an uploaded file. It has no `File`: committing uses the
 * server-side preview id, exactly as an uploaded preview does.
 */
export type StagedPreviewResult =
  | { ok: true; filename: string; preview: ScopedImportPreview }
  | { ok: false; message: string };

const FALLBACK_NAME = "Fetched IBKR statement";

/** Validates a staged preview with the Imports page's own preview schema. */
export function parseStagedPreview(
  staged: FlexStagedPreview,
): StagedPreviewResult {
  const parsed = ScopedImportPreviewSchema.safeParse(staged.preview);
  if (!parsed.success)
    return {
      ok: false,
      message:
        "The fetched statement's preview could not be read, so nothing was imported. Fetch the statement again, or download it from IBKR and upload the CSV here.",
    };
  return {
    ok: true,
    filename: staged.filename.trim() === "" ? FALLBACK_NAME : staged.filename,
    preview: parsed.data,
  };
}

export interface ImportFormState {
  /** A preview upload, commit or rebuild is in flight. */
  busy: boolean;
  fileCount: number;
  /** A fetched statement is open for review. */
  staged: boolean;
  /** The import finished and its result is showing. */
  done: boolean;
}

/**
 * The prompt to show before leaving the import form, or null to leave freely.
 * A running import is never guarded: its commits and rebuild continue after
 * navigation, so there is nothing to lose and nothing to confirm.
 */
export function importLeaveWarning(state: ImportFormState): string | null {
  if (state.busy || state.done) return null;
  if (state.fileCount > 0)
    return "Your selected files have not been imported. Leave this page and discard the selection?";
  if (state.staged)
    return "The fetched statement has not been imported. Leave this page? It stays staged under Fetch from IBKR.";
  return null;
}
