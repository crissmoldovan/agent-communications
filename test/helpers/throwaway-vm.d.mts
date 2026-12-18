export const THROWAWAY_VM_ENV: 'AGENTCOMMS_THROWAWAY_VM';
export const THROWAWAY_VM_MARKER: '/etc/agentcomms-throwaway-vm';
export const REAL_SIGNALS_REASON: 'real signals: throwaway VM only';

export function throwawayVm(options?: {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly exists?: (path: string) => boolean;
  readonly platform?: NodeJS.Platform;
}): boolean;

/** A `node:test` skip: false on a throwaway VM, the reason everywhere else. */
export const REAL_SIGNALS_SKIP: false | 'real signals: throwaway VM only';
