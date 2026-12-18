import { readFileSync } from 'node:fs';
import { type ConfigStore, parseConfig, tenantOfAccountId } from '@agentcomms/core';

/**
 * Which workspace an account belongs to, for what a hand-off says (design 2026-11-06-workspaces WS35): its word, from the
 * file as it reads now, or null when no account has that id, or the file cannot be read. Never its label, and it never
 * throws: what the word is for decides what a null means.
 */
export type WorkspaceOfAccount = (accountId: string) => Promise<string | null>;

export function workspaceOfAccount(config: Pick<ConfigStore, 'load'>): WorkspaceOfAccount {
  return async (accountId) => {
    try {
      return tenantOfAccountId(await config.load(), accountId);
    } catch {
      return null;
    }
  };
}

/**
 * The same at once, for a lane's wake, which names its item and moves its mark with nothing awaited in between: read
 * from the file each time it is asked, which is only when there is an item to name.
 */
export function workspaceOfAccountNow(path: string): (accountId: string) => string | null {
  return (accountId) => {
    try {
      return tenantOfAccountId(parseConfig(readFileSync(path, 'utf8'), path), accountId);
    } catch {
      return null;
    }
  };
}
