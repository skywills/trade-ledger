import { mkdirSync } from "node:fs";
import { rename, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Id } from "../../shared/domain.js";
import type { JobService } from "../jobs/service.js";
import type { Store } from "../storage/database.js";
import { createBackup } from "./backup.js";

const activeBackups = new WeakMap<Store, Set<Promise<void>>>();

export async function drainBackups(store: Store): Promise<void> {
  const active = activeBackups.get(store);
  while (active?.size) await Promise.allSettled(active);
}

/** Starts a backup as a background job; resolves with the job id at once. */
export async function startBackupJob(
  store: Store,
  jobs: JobService,
): Promise<Id> {
  const backupsDir = join(store.dataDir, "backups");
  const jobId = await jobs.create("backup", {
    requestedAt: new Date().toISOString(),
  });
  const controller = new AbortController();
  jobs.register(jobId, controller);
  const pendingPath = join(backupsDir, `${jobId}.tar.partial`);
  const task = (async () => {
    try {
      await jobs.progress(jobId, "snapshotting");
      mkdirSync(backupsDir, { recursive: true });
      await createBackup(store, pendingPath, {
        signal: controller.signal,
      });
      controller.signal.throwIfAborted();
      await rename(pendingPath, join(backupsDir, `${jobId}.tar`));
      // Never overwrite a status a concurrent cancel already recorded.
      await jobs.finishIfRunning(jobId, "complete");
    } catch (error) {
      await jobs.finishIfRunning(
        jobId,
        controller.signal.aborted ? "cancelled" : "failed",
        error instanceof Error ? error.message : String(error),
      );
    } finally {
      await rm(pendingPath, { force: true }).catch(() => undefined);
    }
  })();
  const active = activeBackups.get(store) ?? new Set<Promise<void>>();
  activeBackups.set(store, active);
  active.add(task);
  const release = () => active.delete(task);
  void task.then(release, release);
  return jobId;
}
