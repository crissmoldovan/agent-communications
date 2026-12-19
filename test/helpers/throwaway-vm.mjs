/**
 * Whether this run is on a throwaway VM: the one place a test may send real signals (the owner's rule, 2026-11-27,
 * after another project's test sent `kill -KILL -1` on the owner's Mac and ended every process there). The check is
 * core's (`packages/core/src/kill.ts`): `AGENTCOMMS_THROWAWAY_VM=1` and the root-owned marker
 * `/etc/agentcomms-throwaway-vm`, both.
 *
 * A test that sends a real signal as the thing it tests skips with `REAL_SIGNALS_SKIP` everywhere else.
 */
import { REAL_SIGNALS_REASON, throwawayVm } from '../../packages/core/src/kill.ts';

export {
  REAL_SIGNALS_REASON,
  THROWAWAY_VM_ENV,
  THROWAWAY_VM_MARKER,
  throwawayVm,
} from '../../packages/core/src/kill.ts';

/** A `node:test` skip: false on a throwaway VM, the reason everywhere else. */
export const REAL_SIGNALS_SKIP = throwawayVm() ? false : REAL_SIGNALS_REASON;
