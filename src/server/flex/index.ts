import type { AppConfig } from "../config.js";
import type { JobService } from "../jobs/service.js";
import type { Store } from "../storage/database.js";
import type { FlexClientOptions } from "./client.js";
import { recoverFlexRuns } from "./repository.js";
import { FlexScheduler } from "./scheduler.js";
import { FlexService } from "./service.js";
import { createFlexTokenStore } from "./token-store.js";
import { createFetchTransport, type FlexTransport } from "./transport.js";

/** Test seams; production passes none and gets the real HTTPS transport. */
export interface FlexOptions {
  readonly transport?: FlexTransport;
  readonly now?: () => Date;
  readonly minRunGapMs?: number;
  readonly client?: Partial<Omit<FlexClientOptions, "transport">>;
}

export interface FlexRuntime {
  readonly service: FlexService;
  readonly scheduler: FlexScheduler;
  /** Stops the timer and waits for an in-flight fetch to settle. */
  close(): Promise<void>;
}

/**
 * Composes Flex fetch. Runs a dead process left behind are failed, and the
 * scheduler timer is started only when the saved settings have it enabled, so
 * a default installation creates no timer and makes no network call.
 */
export async function startFlex(
  store: Store,
  jobs: JobService,
  config: Pick<AppConfig, "dataDir" | "secretsDir" | "uploadLimitBytes">,
  options: FlexOptions = {},
): Promise<FlexRuntime> {
  await recoverFlexRuns(
    store,
    (options.now ?? (() => new Date()))().toISOString(),
  );
  const holder: { scheduler: FlexScheduler | null } = { scheduler: null };
  const service = new FlexService({
    store,
    jobs,
    tokens: createFlexTokenStore({
      dataDir: config.dataDir,
      secretsDir: config.secretsDir,
    }),
    transport: options.transport ?? createFetchTransport(),
    limitBytes: config.uploadLimitBytes,
    onSettingsChanged: () => holder.scheduler?.sync(),
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.minRunGapMs === undefined
      ? {}
      : { minRunGapMs: options.minRunGapMs }),
    ...(options.client === undefined ? {} : { client: options.client }),
  });
  const scheduler = new FlexScheduler(service);
  holder.scheduler = scheduler;
  scheduler.sync();
  return {
    service,
    scheduler,
    async close() {
      scheduler.stop();
      await service.close();
    },
  };
}
