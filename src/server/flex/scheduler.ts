import type { FlexService } from "./service.js";

const DEFAULT_TICK_MS = 60_000;

/**
 * Wakes once a minute while Flex fetch is enabled with an interval and asks
 * the service to run when a fetch is due. The timer is unref'd so it never
 * holds the process open, exists only while the feature is on, and is cleared
 * when the app closes. The service itself guarantees one run in flight.
 */
export class FlexScheduler {
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly service: FlexService,
    private readonly tickMs: number = DEFAULT_TICK_MS,
  ) {}

  get running(): boolean {
    return this.timer !== null;
  }

  /** Starts or stops the timer to match the saved settings. */
  sync(): void {
    if (this.service.wantsSchedule()) this.start();
    else this.stop();
  }

  stop(): void {
    if (this.timer === null) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  /** One wake-up; never rejects, the run records its own outcome. */
  async tick(): Promise<void> {
    await this.service.runScheduledIfDue().catch(() => undefined);
  }

  private start(): void {
    if (this.timer !== null) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, this.tickMs);
    this.timer.unref();
  }
}
