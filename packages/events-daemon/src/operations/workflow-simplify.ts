import { EventControlClient } from '../control/client.ts';
import type { WorkflowSimplifyResultV1 } from '../runtime/workflow/simplify.ts';

type Options = { readonly stateDir?: string | undefined };

/**
 * A simpler version of a workflow document (0.37.0 round 3 §4.3): the changes that can't change what it does, each on
 * its own and all together, each a whole document checked as the event service reads one. It writes nothing, so an
 * agent may ask as the person may; using one is putting it in the draft, and saving and approving it as any other.
 */
export async function workflowSimplify(document: unknown, options: Options = {}): Promise<WorkflowSimplifyResultV1> {
  return (await new EventControlClient({ stateDir: options.stateDir }).request('workflow-simplify', {
    document,
  })) as WorkflowSimplifyResultV1;
}
