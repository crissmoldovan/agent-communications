import type { EventSecretReferenceCipher, EventSecretStore, RetiredMasterSweep } from '../store/event-secrets.ts';
import type { WriterQuiescer } from './writer-quiescer.ts';

/** How often the owner looks whether a retired master key it kept for a backup can go: once a minute. */
export const RETIRED_MASTER_SWEEP_INTERVAL_MS = 60_000;

const NOTHING: RetiredMasterSweep = Object.freeze({ destroyed: [], kept: [], failed: [] });

/**
 * Deletes the retired master keys no kept backup needs any more (design 2026-11-20-backups-before-updates §2): a key
 * rotation keeps the one it retires while a kept backup was taken under it, and this lets it go once that backup has —
 * pruned by a fourth backup, or removed by Delete everything. Run as the owner starts, and then once a minute; it takes
 * the writer-quiescer exclusive lease only when what is due has changed since it last looked, so a key a live record
 * still names (a rotation cut short) is not scanned for again and again. One at a time, and it never throws.
 */
export class RetiredMasterSweeper {
  readonly #secrets: Pick<EventSecretStore, 'retiredMastersDue' | 'sweepRetiredMasters'>;
  readonly #cipher: EventSecretReferenceCipher;
  readonly #quiescer: WriterQuiescer;
  readonly #log: (line: string) => void;
  #timer: ReturnType<typeof setInterval> | undefined;
  #sweeping: Promise<RetiredMasterSweep> | undefined;
  #looked: string | null = null;
  #stopped = false;

  constructor(input: {
    readonly secrets: Pick<EventSecretStore, 'retiredMastersDue' | 'sweepRetiredMasters'>;
    readonly cipher: EventSecretReferenceCipher;
    readonly quiescer: WriterQuiescer;
    readonly log: (line: string) => void;
  }) {
    this.#secrets = input.secrets;
    this.#cipher = input.cipher;
    this.#quiescer = input.quiescer;
    this.#log = input.log;
  }

  /** Sweeps every `intervalMs`, until `stop`. */
  start(intervalMs: number = RETIRED_MASTER_SWEEP_INTERVAL_MS): void {
    if (this.#timer !== undefined || this.#stopped) return;
    this.#timer = setInterval(() => {
      void this.sweep();
    }, intervalMs);
    this.#timer.unref?.();
  }

  /** Stops the timer, and waits for a sweep in flight: call it before the event database closes. */
  async stop(): Promise<void> {
    this.#stopped = true;
    if (this.#timer !== undefined) clearInterval(this.#timer);
    this.#timer = undefined;
    await this.#sweeping?.catch(() => undefined);
  }

  /** One sweep, when what is due has changed; one at a time, and never throws. */
  sweep(): Promise<RetiredMasterSweep> {
    if (this.#sweeping !== undefined) return this.#sweeping;
    const running = this.#sweep()
      .catch((error: unknown): RetiredMasterSweep => {
        this.#log(`Agent Comms could not look for retired event master keys to delete: ${text(error)}`);
        return NOTHING;
      })
      .finally(() => {
        this.#sweeping = undefined;
      });
    this.#sweeping = running;
    return running;
  }

  async #sweep(): Promise<RetiredMasterSweep> {
    if (this.#stopped) return NOTHING;
    const due = await this.#secrets.retiredMastersDue();
    if (due === null || due === this.#looked) return NOTHING;
    // Looked at once for what is due now, whatever comes of it: a sweep that fails is said once, not every minute.
    this.#looked = due;
    const swept = await this.#quiescer.withExclusive(() =>
      this.#secrets.sweepRetiredMasters({ cipher: this.#cipher, quiescer: this.#quiescer }),
    );
    if (swept.destroyed.length > 0)
      this.#log(
        `Agent Comms deleted ${swept.destroyed.length} retired event master key(s) that no kept backup needs any more.`,
      );
    for (const { keyId, why } of swept.failed)
      this.#log(`Agent Comms kept the retired event master key ${keyId}, which it could not delete: ${why}`);
    return swept;
  }
}

function text(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
