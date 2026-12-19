import { EventControlClient } from '../control/client.ts';
import type { AnalyseChoice } from '../domain/analyse-model.ts';
import type { PersonSetupOrigin } from '../domain/judge-setup.ts';
import type { RuleAnalyseResultV1 } from '../domain/rule-analyse.ts';

type Options = { readonly stateDir?: string | undefined };

/**
 * Analyse (0.33.0 design §3.3): suggestions for one rule, or for a draft of it, from the rule's own text and content-free
 * counts of its last 30 days, and from a model on the person's own provider key or signed-in subscription. The person's
 * view, at a terminal or in the app: the CLI refuses it inside an MCP server's process, and no MCP tool reaches it. It
 * never applies anything.
 */
export async function ruleAnalyse(
  ruleId: string,
  options: Options & {
    readonly draft?: Readonly<Record<string, unknown>> | undefined;
    readonly provider?: AnalyseChoice | undefined;
    /** The workspace a draft with no accounts yet is for; a workflow's is worked out from its accounts. */
    readonly tenant?: string | undefined;
    /** The person's origin, as the CLI checked it: the owner takes Analyse from nobody else. */
    readonly origin?: PersonSetupOrigin | undefined;
  } = {},
): Promise<RuleAnalyseResultV1> {
  return (await new EventControlClient({
    stateDir: options.stateDir,
    ...(options.origin === undefined ? {} : { clientName: options.origin }),
  }).request('rule-analyse', {
    ruleId,
    ...(options.draft === undefined ? {} : { draft: options.draft }),
    ...(options.provider === undefined ? {} : { provider: options.provider }),
    ...(options.tenant === undefined ? {} : { tenant: options.tenant }),
  })) as RuleAnalyseResultV1;
}
