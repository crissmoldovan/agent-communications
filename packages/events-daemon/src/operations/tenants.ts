import {
  AI_ACCOUNTS,
  aiAccountEnabledIn,
  CommsError,
  type Config,
  jobAccount,
  readAiAccounts,
  readTenants,
  withAiAccount,
  withTenantJob,
} from '@agentcomms/core';
import { EventControlClient } from '../control/client.ts';
import { JUDGE_JOB_ROUTE_IDS, judgeSubscriptionRouteById } from '../domain/judge-routes.ts';
import {
  adoptionLeft,
  type TenantAdoptApplyResultV1,
  type TenantAdoptCrossingV1,
  type TenantAdoptLinearV1,
  type TenantAdoptPlacedV1,
  type TenantAdoptPlanV1,
  type TenantAdoptUnfinishedV1,
  type TenantUsesV1,
} from '../runtime/tenant-control.ts';
import { type AiChangeOptions, changeSurface, coreFor, localAnswers, subscriptionSignedIn } from './ai-accounts.ts';

/*
 * Adoption's second half (design 2026-11-06-workspaces WS30): what core's half cannot do, as core cannot read workflows.
 * From AI accounts on, step 5: each account with a key or sign-in is enabled in exactly the workspaces whose active
 * workflows use it. The person's, once, with a preview, and safe to run again: it adds, so it never narrows what the person
 * has enabled, and with nothing to do it leaves the file's bytes alone. Refused, it leaves core's half standing and writes
 * nothing of its own, so running it again finishes the job (Review Focus 3).
 *
 * Step 6, Linear: the one key becomes one connection, in the event service's own tables, so the owner does it. It comes
 * last, as it asks Linear: if Linear does not answer, what is above stays done, and running it again finishes the job.
 */

export interface EventsTenantAdoptResultV1 {
  readonly dryRun: boolean;
  /** Each AI account this enables somewhere new, and only where it is new. */
  readonly aiAccounts: readonly { readonly id: string; readonly in: readonly string[] }[];
  /** What Describe it and Analyse could run on, here and enabled nowhere: their use leaves no record, so the person ticks. */
  readonly offers: readonly string[];
  /** Each job this fills, where nobody has chosen one, from what is enabled there. */
  readonly jobs: readonly { readonly word: string; readonly job: string; readonly value: string }[];
  /** Each project, target and subscriber this placed, and why: `unplaced` and `disagreed` are for the person to look at. */
  readonly placed: readonly TenantAdoptPlacedV1[];
  /** Each active workflow's crossings, by name: they stop, and nothing was moved to hide them. Empty when none crosses. */
  readonly crossing: readonly TenantAdoptCrossingV1[];
  /** Where the one Linear key is connected, that the person must say where, or null with nothing to do. */
  readonly linear: TenantAdoptLinearV1;
  /** What did not finish, in plain words: empty when it all did. Running again finishes it, and changes nothing else. */
  readonly unfinished: readonly TenantAdoptUnfinishedV1[];
}

/**
 * What belongs to a workspace on this side of the wall, as counts (`workspace uses`): core asks it through its launcher
 * before `workspace remove`, and `comms_tenant_show` carries them to a chat, as they name nothing.
 */
export function tenantUses(
  word: string,
  options: { readonly stateDir?: string | undefined } = {},
): Promise<TenantUsesV1> {
  return new EventControlClient({ stateDir: options.stateDir }).request('tenant-uses', {
    tenant: word,
  }) as Promise<TenantUsesV1>;
}

/** What Describe it and Analyse can run on, in the order a job takes them. */
const DESCRIBE_CHOICES: readonly string[] = ['claude', 'openrouter', 'anthropic'];
const ANALYSE_CHOICES: readonly string[] = ['openrouter', 'anthropic'];

interface Adoption extends Pick<EventsTenantAdoptResultV1, 'aiAccounts' | 'offers' | 'jobs'> {
  readonly after: Config;
}

/** What this adds to `config`, given what the event service said and which accounts have a credential. */
function adoptionOf(
  config: Config,
  plan: TenantAdoptPlanV1,
  credentialed: ReadonlySet<string>,
  createdAt: string,
): Adoption {
  let after = config;
  const aiAccounts: { id: string; in: readonly string[] }[] = [];
  for (const { id, in: wanted } of plan.uses) {
    if (!credentialed.has(id)) continue;
    const had = readAiAccounts(config).get(id)?.in ?? [];
    if (had === 'all') continue;
    const fresh = wanted.filter((word) => !had.includes(word));
    if (fresh.length === 0) continue;
    aiAccounts.push({ id, in: fresh });
    after = withAiAccount(after, id, { in: [...had, ...fresh] });
  }
  const offers = DESCRIBE_CHOICES.filter((id) => {
    const reach = readAiAccounts(after).get(id)?.in ?? [];
    return credentialed.has(id) && (reach === 'all' ? false : reach.length === 0);
  });
  const jobs: { word: string; job: string; value: string }[] = [];
  const fill = (word: string, job: 'judging' | 'describe' | 'analyse', choices: readonly string[]): void => {
    if (readTenants(after).get(word)?.jobs[job] !== undefined) return;
    const value = choices.find((choice) => {
      const account = jobAccount(job, choice);
      return account !== null && aiAccountEnabledIn(after, account, word);
    });
    if (value === undefined) return;
    jobs.push({ word, job, value });
    after = withTenantJob(after, word, job, value, createdAt);
  };
  for (const word of readTenants(after).keys()) {
    // The hosted routes first, then this Mac's: a workspace whose workflows judge on this Mac alone gets that. Never a
    // subscription's: judging on the person's plan is only ever their own choice (owner decision 2026-11-18).
    fill(
      word,
      'judging',
      JUDGE_JOB_ROUTE_IDS.filter((id) => judgeSubscriptionRouteById(id) === undefined),
    );
    fill(word, 'describe', DESCRIBE_CHOICES);
    fill(word, 'analyse', ANALYSE_CHOICES);
  }
  return { aiAccounts, offers, jobs, after };
}

/**
 * `agent-events workspace adopt`. A dry run is its preview and writes nothing. It asks the event service what its active
 * workflows use, and with the service off it says so and writes nothing.
 */
export async function eventsTenantAdopt(
  request: {
    readonly dryRun: boolean;
    /** Where the one Linear key goes: the person's choice, when the workflows do not say. */
    readonly linear?: { readonly tenant?: string | undefined } | undefined;
  },
  options: AiChangeOptions & {
    readonly now?: (() => Date) | undefined;
  },
): Promise<EventsTenantAdoptResultV1> {
  const { approvedBy, surface } = changeSurface(options);
  const env = options.env ?? process.env;
  const client = new EventControlClient({ stateDir: options.stateDir, clientName: options.origin });
  // The rest of adoption, on the event service's side. A dry run says what this would enable, so its list of what crosses doesn't
  // name what this run would fix.
  const serviceSteps = (
    enabling: readonly { readonly id: string; readonly in: readonly string[] }[],
  ): Promise<TenantAdoptApplyResultV1> => {
    const { tenant } = request.linear ?? {};
    return client.request('tenant-adopt-apply', {
      dryRun: request.dryRun,
      linear: tenant === undefined ? {} : { tenant },
      ...(request.dryRun && enabling.length > 0 ? { enabling } : {}),
    }) as Promise<TenantAdoptApplyResultV1>;
  };
  let plan: TenantAdoptPlanV1;
  try {
    plan = (await client.request('tenant-adopt-plan', {})) as TenantAdoptPlanV1;
  } catch (error) {
    if (error instanceof CommsError && error.code === 'NOT_FOUND')
      throw new CommsError('TRANSIENT', 'the event service is off, so the rest of adoption has not been done', {
        details: { reason: 'EVENT_SERVICE_OFF' },
        hint: 'Turn the event service on, then run this again. What is already done stays done.',
      });
    throw error;
  }
  // Each account that could be enabled, or offered: its slot, its program's own answer, or the local server's.
  const credentialed = new Set<string>();
  const looked = new Set([...plan.uses.map(({ id }) => id), ...DESCRIBE_CHOICES]);
  for (const { id, kind, hidden } of AI_ACCOUNTS) {
    if (!looked.has(id)) continue;
    const has =
      hidden === true ||
      (kind === 'key'
        ? plan.keys.includes(id)
        : kind === 'subscription'
          ? await subscriptionSignedIn(id, env)
          : await (options.localAnswers ?? localAnswers)());
    if (has) credentialed.add(id);
  }
  const core = coreFor(options);
  const createdAt = (options.now ?? (() => new Date()))().toISOString();
  const preview = adoptionOf(await core.config.load(), plan, credentialed, createdAt);
  const { aiAccounts, offers, jobs } = preview;
  const nothing = aiAccounts.length === 0 && jobs.length === 0;
  if (request.dryRun || nothing)
    return { dryRun: request.dryRun, aiAccounts, offers, jobs, ...(await serviceSteps(aiAccounts)) };
  // Worked out again under the lock, from the file as it is then, with the consent paths the preview lists.
  let applied = preview;
  await core.config.update(
    (current) => {
      applied = adoptionOf(current, plan, credentialed, createdAt);
      return applied.after;
    },
    { consent: { kind: 'loosening-consent', paths: aiAccounts.map(({ id }) => `aiAccounts.${id}`) } },
  );
  const audited = (outcome: 'ok' | 'failed', reason: string | null) =>
    core.audit.append({
      inboxId: '',
      operation: 'events.tenantAdopt',
      outcome,
      ...(surface === undefined ? {} : { surface, origin: surface }),
      ids: { accounts: applied.aiAccounts.map(({ id }) => id), approvedBy },
      ...(reason === null ? {} : { reason }),
    });
  // The line says how all of it went, so it comes after the service's half, which can stop or leave Linear undone.
  let steps: TenantAdoptApplyResultV1;
  try {
    steps = await serviceSteps([]);
  } catch (error) {
    await audited('failed', 'the event service did not finish');
    throw error;
  }
  const left = adoptionLeft(steps);
  await audited(left === null ? 'ok' : 'failed', left);
  return {
    dryRun: false,
    aiAccounts: applied.aiAccounts,
    offers: applied.offers,
    jobs: applied.jobs,
    ...steps,
  };
}
