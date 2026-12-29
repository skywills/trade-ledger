import { cancelActiveBuilds, drainActiveBuilds } from "../builds/service.js";
import { cancelActiveChats, drainActiveChats } from "../chat/service.js";
import type { Store } from "../storage/database.js";
import { drainBackups } from "./backup-job.js";

export interface ShutdownOptions {
  readonly cancelChats?: () => void;
  readonly drainChats?: () => Promise<void>;
  readonly cancelBuilds?: () => void;
  readonly drainBuilds?: () => Promise<void>;
}

/**
 * Graceful termination. Cancels in-flight chat turns through each thread's
 * session, aborts every in-flight rebuild so a candidate observed mid-flight is
 * cancelled before it can be activated, then awaits both until settled.
 * Accepted backups finish publishing before the writer queue drains.
 * The caller closes the app and store afterwards.
 */
export async function shutdown(
  store: Store,
  options: ShutdownOptions = {},
): Promise<void> {
  // Cancellation is driven through the process-wide registries so detached
  // work is stopped directly; no external signal is threaded through.
  const cancelChats = options.cancelChats ?? cancelActiveChats;
  const drainChats = options.drainChats ?? drainActiveChats;
  const cancelBuilds = options.cancelBuilds ?? cancelActiveBuilds;
  const drainBuilds = options.drainBuilds ?? drainActiveBuilds;

  cancelChats();
  cancelBuilds();

  await Promise.all([drainChats(), drainBuilds()]);
  await drainBackups(store);
  await store.queue.drain();
}
