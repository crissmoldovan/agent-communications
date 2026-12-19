/**
 * Doctor's fixes as the desktop app's actions (screens rework §9).
 */

/**
 * A fix the desktop app can run itself, as a button beside the fix's words (screens rework §9): one of the app's own
 * calls (`apps/desktop/src/ipc.ts`'s `Call`), by its kind and its arguments, which the app's allow-list checks again
 * before anything runs. A change it makes still asks the person first, as every change the app prepares does: `update`
 * and setting the background job up come back with their preview, signing in again opens the browser. Only a fix one of
 * these calls carries out exactly as its words say is offered; a fix that needs an approval at a terminal, or a command
 * the app has no call for, stays words.
 */
export type DoctorAction =
  | { readonly kind: 'update' }
  | { readonly kind: 'updateBackgroundJob'; readonly on: boolean }
  | {
      readonly kind: 'signInStart';
      readonly channel: 'gmail' | 'slack';
      readonly account: string;
      readonly again: true;
      /** A Slack workspace's access to sign in again with: its own when left out. */
      readonly mode?: 'read' | 'send';
    };

/** Signing in to `account` again, as a doctor's fix the app runs (`DoctorAction`): for Slack, with `mode` if given. */
export function signInAgainAction(
  channel: 'gmail' | 'slack',
  account: string,
  mode?: 'read' | 'send' | undefined,
): DoctorAction {
  return { kind: 'signInStart', channel, account, again: true, ...(mode === undefined ? {} : { mode }) };
}
