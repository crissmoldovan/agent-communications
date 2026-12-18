export interface LoopbackSealAttempt {
  readonly what: string;
  readonly target: string;
}

export function assertLoopbackSeal(): void;
export function loopbackSealAttempts(): LoopbackSealAttempt[];
/** Arms the keychain guard in this process, once: what `keychain-guard-preload.mjs` runs. */
export function guardKeychain(): void;
