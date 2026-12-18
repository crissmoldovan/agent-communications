import { EventControlClient } from '../control/client.ts';

export interface StopResult {
  readonly stopping: true;
}

/**
 * Requests a clean foreground-owner shutdown through the authenticated local control protocol. `for: 'restore'` is
 * core's `backup restore` (`agent-events stop --for restore`): the owner's clean-stop marker then says `restore`, and
 * the desktop app keeps its switch on rather than taking the stop for the person's.
 */
export async function stop(
  options: { readonly stateDir?: string | undefined; readonly for?: 'restore' | undefined } = {},
): Promise<StopResult> {
  const args = options.for === undefined ? {} : { for: options.for };
  return (await new EventControlClient({ stateDir: options.stateDir }).request('stop', args)) as StopResult;
}
