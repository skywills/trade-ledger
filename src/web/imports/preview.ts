import { z } from "zod";
import { ImportPreviewSchema } from "../api.js";

/**
 * Import preview as the Imports page reads it: the shared preview plus the
 * file's scope (accounts and activity date range). Both default to "unknown"
 * so a server that predates the scope fields still previews.
 */
export const ScopedImportPreviewSchema = ImportPreviewSchema.extend({
  accounts: z.array(z.string()).default([]),
  activity: z
    .object({ from: z.string(), to: z.string() })
    .nullable()
    .default(null),
});
export type ScopedImportPreview = z.infer<typeof ScopedImportPreviewSchema>;

export const ScopedPreviewResponseSchema = z.object({
  previews: z.array(ScopedImportPreviewSchema),
});

/** "Account U1" / "Accounts U1, U2" / a plain note when none was found. */
export function accountsLabel(accounts: readonly string[]): string {
  if (accounts.length === 0) return "Account not found in file";
  return `${accounts.length === 1 ? "Account" : "Accounts"} ${accounts.join(", ")}`;
}

/** Whether the imports list should show a build in progress, not "empty". */
export function awaitingFirstListing(
  step: "idle" | "uploading" | "committing" | "building",
  listed: number,
): boolean {
  return listed === 0 && (step === "committing" || step === "building");
}
