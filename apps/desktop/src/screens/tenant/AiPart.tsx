/**
 * The workspace's AI part (screens rework design 2026-11-16, S2, J1, I1; boards `workspace-settings.html` AI,
 * `ai-journeys.html`): one row for each job — Judging, Describe it and Analyse — each with its ⓘ, what it runs on here and
 * how that stands; Set up, or Change…, opens its journey, and ⋯ Stop using it here, which says what stops first. It
 * replaces the Judges screen as the place judging is set up.
 *
 * A journey asks only what is not answered yet: where judging runs, which account, its key while it has none, its model
 * where there is more than one. A key is typed in place, into a field React never holds, and goes to this Mac's keychain,
 * with the AI accounts. Done, it uses what was chosen here: the AI account is allowed in this workspace, the judge set up
 * on this Mac where it is not already, and the job set. Where the app can't attest the person, each of those goes to a
 * terminal, as AI accounts' changes do.
 */
import { Button, Field, FieldLabel, Panel, PasswordInput, Row } from '@cueplusplus/ui';
import { type ReactNode, useRef, useState } from 'react';
import { useBridge } from '../../bridge-context.tsx';
import { DoInTerminal, refusedAsUnattested, setupsAtTerminal } from '../../components/DoInTerminal.tsx';
import { InfoPopover } from '../../components/InfoPopover.tsx';
import { type JourneyDone, JourneyShell } from '../../components/Journey.tsx';
import {
  type JourneyChoice,
  JourneyChoices,
  JourneyQuestion,
  JourneyTicked,
  JourneyWaiting,
} from '../../components/JourneyParts.tsx';
import { localStatusWords, PROVIDERS_COPY } from '../../components/judges/copy.ts';
import { StatusMark } from '../../components/ListItems.tsx';
import { LoadingLine } from '../../components/Loading.tsx';
import { PartHeading } from '../../components/PartHeading.tsx';
import { RowMenu } from '../../components/RowMenu.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { useCall } from '../../hooks/use-call.ts';
import { useChange } from '../../hooks/use-change.ts';
import {
  AI_ACCOUNT_IDS,
  type AiAccountId,
  type Call,
  errorMessage,
  type JudgeSetupCall,
  type TenantJobName,
  type TerminalCommand,
} from '../../ipc.ts';
import { type JudgeRouteRow, type LocalModelStatus, readListedJudges, readLocalModelStatus } from '../../providers.ts';
import { JUDGE_KINDS_LIST, JUDGES_LIST } from '../../screen-reads.ts';
import {
  type AiAccountView,
  aiEnabledIn,
  readStopping,
  type StoppingWorkflow,
  type TenantViewV1,
} from '../../tenants.ts';
import { AiSignInHereView, useAiSignInHere } from '../accounts/sign-in-here.tsx';
import { OLLAMA_STATUS } from './AiAccounts.tsx';
import { AI_ACCOUNT_WORDS, LOCAL_ACCOUNT_NAME, usesLine } from './ai-account-words.ts';
import {
  isKeyAccount,
  isReady,
  isSubscription,
  JOB_CAN,
  type JudgingAnswers,
  type JudgingFacts,
  type JudgingStep,
  judgingAccounts,
  judgingAt,
  judgingBackTo,
  judgingNotice,
  judgingRoute,
  judgingSteps,
  kindsOn,
  localSetUp,
  NO_JUDGING_ANSWERS,
  NO_PICK_ANSWERS,
  type PickAnswers,
  pickAt,
  pickSteps,
  routeAccount,
  routeSetUp,
  routesThrough,
} from './ai-jobs.ts';
import { JUDGE_ROUTES, judgeRoutesOf } from './set-up.ts';
import { StopsSheet } from './TakeOutSheet.tsx';
import { useTenantView } from './TenantProvider.tsx';
import { useAiAccountList, useCheckUntilSignedIn } from './use-ai-accounts.ts';

export const AI_PART_COPY = {
  title: 'AI',
  help: 'About the AI jobs',
  jobs: { judging: 'Judging', describe: 'Describe it', analyse: 'Analyse' },
  notSetUp: 'Not set up',
  ready: 'Ready',
  setUp: 'Set up',
  change: 'Change…',
  more: (job: string) => `More for ${job}`,
  stopUsing: (what: string) => `Stop using ${what} here…`,
  forJob: (account: string, job: string) => `${account} for ${job}`,
  nothing: '—',
  couldNotCheck: 'Couldn’t check',
  onThisMac: (model: string) => `${model} · On this Mac`,
  through: (model: string, account: string) => `${model} · ${account}`,
  setUpDone: (job: string, where: string) => `${job} is set up in ${where}`,
  stopped: (job: string, where: string) => `${job} is no longer set up in ${where}`,
  // The journeys.
  titles: {
    judging: (where: string) => `Set up judging · ${where}`,
    describe: (where: string) => `Describe it · ${where}`,
    analyse: (where: string) => `Analyse · ${where}`,
  },
  where: 'Where should judging run?',
  mac: 'On this Mac',
  macSub: 'Free and private · slower',
  account: 'Through an AI account',
  accountSub: 'Faster · billed by the account',
  ollamaRunning: 'Ollama is running',
  ollamaNot: 'Ollama isn’t answering',
  isReady: (name: string) => `${name} is ready`,
  needsKey: 'Needs a key',
  keyAdded: 'Key added',
  signedIn: 'Signed in',
  notSignedIn: 'Not signed in',
  which: 'Which account?',
  model: 'Which model?',
  suggested: 'Suggested',
  ollamaTitle: 'Ollama isn’t ready',
  checkAgain: 'Check again',
  useAccount: 'Run it through an AI account instead',
  addKey: (name: string) => `Add your ${name} key`,
  keyField: (name: string) => `${name} key`,
  keyPlaceholder: 'Paste it here',
  keyKept: 'Kept in this Mac’s keychain, with your AI accounts.',
  saveKey: 'Save and go on',
  describeWho: 'What should draft your workflows?',
  analyseWho: 'What should suggest changes?',
  signInTo: (name: string) => `Sign in to ${name}`,
  signIn: 'Sign in…',
  waiting: 'Waiting for you…',
  waitingWhere: 'Sign in in Terminal. This updates by itself when you’re done.',
  signedInAs: (who: string) => `Signed in as ${who}`,
  next: 'Next',
  back: 'Back',
  cancel: 'Cancel',
  applyHere: (where: string) => `Use it in ${where}`,
  saveAndUse: (where: string) => `Save, and use it in ${where}`,
  whereGoes: 'Where a message goes',
  done: {
    way: 'Where',
    account: 'Account',
    key: 'Key',
    model: 'Model',
    who: 'Runs on',
    signIn: 'Sign-in',
  },
  wayMac: 'On this Mac',
  wayMacRunning: 'On this Mac · Ollama is running',
  wayAccount: 'Through an AI account',
  keyAlready: (name: string) => `${name} · key added already`,
  keySaved: (name: string) => `${name} key, in this Mac’s keychain`,
  // Stop using it here.
  stopTitle: (what: string, where: string) => `Stop using ${what} in ${where}?`,
  stopIt: 'Stop using it',
  stopItAnd: (count: number) => `Stop using it, and stop ${count === 1 ? '1 workflow' : `${count} workflows`}`,
  keepIt: 'Keep it',
  /** Said in the list of what stops when the account leaves the workspace too: no other job here uses it. */
  takesOut: (name: string, where: string) => `${name} is taken out of ${where} too: no other job here uses it.`,
  nothingStops: {
    judging: 'No workflow stops. A new workflow here asks for a judge until judging is set up again.',
    describe: 'No workflow stops. Describe it waits until you choose another AI here.',
    analyse: 'No workflow stops. Analyse waits until you choose another AI here.',
  },
  notDone: 'It was not set up.',
} as const;

/** What each job is (I1): two plain sentences, what it does with an example, and what it runs on. */
export const JOB_INFO: Readonly<Record<TenantJobName, readonly string[]>> = {
  judging: [
    'Judging answers a workflow’s yes-or-no question about a message, like “Is this someone asking for a quote?”.',
    'It runs on a small, fast model, through one of your AI accounts or on this Mac.',
  ],
  describe: [
    'Describe it turns what you write into a workflow, like “When a client sends an invoice, add it to the Invoices sheet”.',
    'It runs on a large model through one of your AI accounts.',
  ],
  analyse: [
    'Analyse reads a workflow and says how to make it better, like a step that could miss some messages.',
    'It runs on a large model through one of your AI accounts.',
  ],
};

const JOBS: readonly TenantJobName[] = ['judging', 'describe', 'analyse'];

/** Where Ollama is asked for its status, and the model a judge on this Mac uses: the CLI's own defaults. */
const OLLAMA_URL = 'http://127.0.0.1:11434';

/** One job as it stands here: what it runs on, in words, and the AI account that is. */
export interface JobNow {
  readonly job: TenantJobName;
  /** What core keeps: a route's id for judging, an AI account for the others. */
  readonly value: string | undefined;
  readonly account: AiAccountId | null;
  /** What it runs on, in words: the AI account's or the model's name, which the person's own data may name. */
  readonly label: string | null;
  /** Chosen, and what it runs on can run here. */
  readonly ready: boolean;
  readonly loading: boolean;
}

const asAccount = (id: string | null | undefined): AiAccountId | null =>
  id !== null && id !== undefined && (AI_ACCOUNT_IDS as readonly string[]).includes(id) ? (id as AiAccountId) : null;

/** Who a signed-in program says it is signed in as, where it says an email. */
function accountEmail(id: AiAccountId, accounts: readonly AiAccountView[] | null): string | null {
  const identity = accounts?.find((account) => account.id === id)?.identity;
  return identity !== null && identity !== undefined && 'email' in identity ? identity.email : null;
}

/** An AI account's name: a signed-in program as the local account (owner, 2026-11-18); a key's by its provider. */
function accountName(id: AiAccountId): string {
  return isSubscription(id) ? LOCAL_ACCOUNT_NAME[id] : AI_ACCOUNT_WORDS[id].short;
}

/** An AI account's name, and who it is signed in as where the program says (`Local Claude account · ana@acme.example`). */
function accountLabel(id: AiAccountId, accounts: readonly AiAccountView[] | null): string {
  const email = accountEmail(id, accounts);
  return email === null ? accountName(id) : `${accountName(id)} · ${email}`;
}

/**
 * An account as a choice: its name, and under it who it is signed in as — a signed-in program's email comes second,
 * after the words that say it is the person's own account on this Mac (owner, 2026-11-18) — or else `otherwise`.
 */
function accountChoice(
  id: AiAccountId,
  accounts: readonly AiAccountView[] | null,
  otherwise: ReactNode,
): { label: ReactNode; sub: ReactNode } {
  const email = accountEmail(id, accounts);
  return { label: accountName(id), sub: email === null ? otherwise : <UntrustedText text={email} /> };
}

/**
 * The AI part's reads, once for the part, its rail's dot and Set up: this Mac's AI accounts, the judges' routes, how Ollama
 * stands where judging can run on this Mac, and which judges are set up on this Mac (judge setup is Mac-wide).
 */
export function useAiHere(tenant: TenantViewV1) {
  const { reload: reloadTenants } = useTenantView();
  const list = useAiAccountList({ check: 'once' });
  const { accounts } = list;
  const routesRead = useCall<unknown>(JUDGE_ROUTES).result;
  const { routes, local } = judgeRoutesOf(routesRead);
  const ollamaRead = useCall<unknown>(local === null ? null : OLLAMA_STATUS);
  const ollama = ollamaRead.result.state === 'ready' ? readLocalModelStatus(ollamaRead.result.value) : null;
  const kindsRead = useCall<unknown>(JUDGE_KINDS_LIST);
  const judgesRead = useCall<unknown>(JUDGES_LIST);
  const kinds = kindsRead.result.state === 'ready' ? kindsOn(kindsRead.result.value) : null;
  const judges = judgesRead.result.state === 'ready' ? readListedJudges(judgesRead.result.value) : null;
  const loading = list.result.state === 'loading' && accounts === null;
  const routesLoading = routesRead.state === 'loading';
  const canRun = (id: string | null) =>
    id !== null && (accounts ?? []).some((account) => account.id === id && account.hasCredential !== false);

  const judging = ((): JobNow => {
    const value = tenant.jobs.judging;
    const hosted = routes.find((route) => route.id === value);
    const onMac = local !== null && local.id === value;
    const account = asAccount(hosted === undefined ? (onMac ? 'ollama' : null) : routeAccount(hosted));
    const label =
      hosted !== undefined
        ? hosted.family === 'subscription' && account !== null
          ? accountLabel(account, accounts)
          : AI_PART_COPY.through(hosted.modelName, AI_ACCOUNT_WORDS[account ?? 'openrouter'].short)
        : onMac
          ? AI_PART_COPY.onThisMac(ollama?.model ?? AI_ACCOUNT_WORDS.ollama.short)
          : null;
    return {
      job: 'judging',
      value,
      account,
      label,
      ready: label !== null && canRun(account),
      loading: loading || routesLoading,
    };
  })();
  const pick = (job: 'describe' | 'analyse'): JobNow => {
    const value = tenant.jobs[job];
    const account = asAccount(value);
    const offered = account !== null && JOB_CAN[job].includes(account);
    return {
      job,
      value,
      account,
      label: offered && account !== null ? accountLabel(account, accounts) : null,
      ready: offered && canRun(account),
      loading,
    };
  };
  const jobs: Record<TenantJobName, JobNow> = { judging, describe: pick('describe'), analyse: pick('analyse') };
  const reloadAll = async () => {
    await Promise.all([list.reload(), reloadTenants(), kindsRead.reload(), judgesRead.reload()]);
  };
  return {
    accounts,
    accountsRead: list.result,
    askQuietly: list.askQuietly,
    reloadAccounts: list.reload,
    routes,
    local,
    routesLoading,
    ollama,
    ollamaLoading: ollamaRead.result.state === 'loading',
    reloadOllama: ollamaRead.reload,
    kinds,
    judges,
    jobs,
    reloadAll,
    /** Judging is picked here, and can run: Set up's line, and the rail's dot. Undefined while the reads are out. */
    judgingSet: judging.loading ? undefined : judging.ready,
    judgingOn: judging.label,
    /** A job here that runs on nothing: the rail marks AI. */
    needsYou: accounts !== null && JOBS.some((job) => !jobs[job].loading && !jobs[job].ready),
  };
}

export type AiHere = ReturnType<typeof useAiHere>;

/** How a job's line says it stands: Ready, Not set up, or how Ollama stands where judging runs on this Mac. */
function stateOf(now: JobNow, ai: AiHere): { tone: 'ok' | 'warn'; words: string } {
  if (!now.ready) return { tone: 'warn', words: AI_PART_COPY.notSetUp };
  if (now.job === 'judging' && now.account === 'ollama' && ai.ollama !== null && ai.ollama.state !== 'ready')
    return { tone: 'warn', words: AI_PART_COPY.ollamaNot };
  return { tone: 'ok', words: AI_PART_COPY.ready };
}

/** The part: its heading, a line per job, and the journey or sheet open from one. */
export function AiPart({ tenant, ai, help }: { tenant: TenantViewV1; ai: AiHere; help?: ReactNode }) {
  const [journey, setJourney] = useState<TenantJobName | null>(null);
  const [stopping, setStopping] = useState<TenantJobName | null>(null);
  const [said, say] = useState<string | null>(null);
  const finished = (job: TenantJobName) => {
    setJourney(null);
    say(AI_PART_COPY.setUpDone(AI_PART_COPY.jobs[job], tenant.label));
  };
  return (
    <section
      aria-label={AI_PART_COPY.title}
      data-part-body="ai"
      className="flex max-w-[48rem] flex-col gap-(--cue-space-4)"
    >
      <PartHeading title={AI_PART_COPY.title} help={help} />
      {said === null ? null : (
        <p role="status" className="m-0 text-fg-muted">
          <UntrustedText text={said} />
        </p>
      )}
      <Panel>
        {JOBS.map((job) => (
          <JobLine
            key={job}
            now={ai.jobs[job]}
            ai={ai}
            onOpen={() => {
              say(null);
              setJourney(job);
            }}
            onStop={() => {
              say(null);
              setStopping(job);
            }}
          />
        ))}
      </Panel>
      {journey === null ? null : (
        <AiJourney
          key={journey}
          job={journey}
          tenant={tenant}
          ai={ai}
          onClose={() => setJourney(null)}
          onDone={() => finished(journey)}
        />
      )}
      {stopping === null ? null : (
        <StopSheet
          job={stopping}
          tenant={tenant}
          ai={ai}
          onClose={() => setStopping(null)}
          onStopped={() => {
            setStopping(null);
            say(AI_PART_COPY.stopped(AI_PART_COPY.jobs[stopping], tenant.label));
          }}
        />
      )}
    </section>
  );
}

/** A job's journey, from its line here or from Set up: Judging's, or Describe it's and Analyse's. */
export function AiJourney({
  job,
  tenant,
  ai,
  onClose,
  onDone,
}: {
  job: TenantJobName;
  tenant: TenantViewV1;
  ai: AiHere;
  onClose: () => void;
  onDone: () => void;
}) {
  return job === 'judging' ? (
    <JudgingJourney tenant={tenant} ai={ai} onClose={onClose} onDone={onDone} />
  ) : (
    <PickJourney job={job} tenant={tenant} ai={ai} onClose={onClose} onDone={onDone} />
  );
}

/** One job's line (board `ai-journeys` AI part): its name and ⓘ, what it runs on, how it stands, and what to do. */
function JobLine({ now, ai, onOpen, onStop }: { now: JobNow; ai: AiHere; onOpen: () => void; onStop: () => void }) {
  const name = AI_PART_COPY.jobs[now.job];
  const state = stateOf(now, ai);
  return (
    <Row data-job={now.job} className="@container group flex items-center gap-(--cue-space-3)">
      <span className="flex w-32 shrink-0 items-center gap-(--cue-space-2) font-medium text-fg">
        <span className="min-w-0 truncate">{name}</span>
        <InfoPopover term={name} sentences={JOB_INFO[now.job]} />
      </span>
      {now.loading ? (
        <span className="min-w-0 flex-1">
          <LoadingLine />
        </span>
      ) : ai.accounts === null ? (
        // The AI accounts can't be read here: what's chosen still says so, and nothing is offered in its place.
        <>
          <span data-slot="job-runs-on" className="min-w-0 flex-1 truncate text-fg-muted">
            {now.label === null ? AI_PART_COPY.nothing : <UntrustedText text={now.label} />}
          </span>
          <StatusMark tone="neutral">{AI_PART_COPY.couldNotCheck}</StatusMark>
        </>
      ) : (
        <>
          <span data-slot="job-runs-on" className="min-w-0 flex-1 truncate text-fg-muted">
            {now.label === null || !now.ready ? AI_PART_COPY.nothing : <UntrustedText text={now.label} />}
          </span>
          <span className="flex shrink-0 items-center gap-(--cue-space-2)">
            <StatusMark tone={state.tone}>{state.words}</StatusMark>
            <Button size="sm" variant={now.ready ? 'secondary' : 'primary'} onClick={onOpen}>
              {now.ready ? AI_PART_COPY.change : AI_PART_COPY.setUp}
            </Button>
            {now.value === undefined || now.account === null ? null : (
              <RowMenu
                always
                label={AI_PART_COPY.more(name)}
                items={[
                  {
                    label: AI_PART_COPY.stopUsing(AI_PART_COPY.forJob(AI_ACCOUNT_WORDS[now.account].short, name)),
                    danger: true,
                    onSelect: onStop,
                  },
                ]}
              />
            )}
          </span>
        </>
      )}
    </Row>
  );
}

/**
 * Using what a journey chose here (J1's end): the AI account allowed in this workspace where it is not, the judge set up
 * on this Mac where it is not already (judging only), then the job set. Each change that the app can't make for the
 * person goes to a terminal; once it is done there, what follows goes on.
 */
function useFinish(tenant: TenantViewV1, ai: AiHere) {
  const { run } = useChange();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [terminal, setTerminal] = useState<{ command: TerminalCommand; after: () => void } | null>(null);
  const failed = (outcome: { message: string; hint: string | null }) =>
    setProblem([outcome.message, outcome.hint].filter(Boolean).join(' '));

  /** Runs the steps in turn; one that must be done at a terminal waits there, and the rest follow once it is. */
  const go = async (
    steps: readonly Extract<Call, { kind: 'eventsAiEnable' } | JudgeSetupCall>[],
    job: TenantJobName,
    value: string,
    done: () => void,
  ): Promise<void> => {
    setBusy(true);
    setProblem(null);
    for (const [index, step] of steps.entries()) {
      const rest = () => void go(steps.slice(index + 1), job, value, done);
      if (setupsAtTerminal()) {
        setBusy(false);
        setTerminal({ command: { kind: 'atTerminal', call: step }, after: rest });
        return;
      }
      const outcome = await run(step);
      if (outcome.state === 'failed') {
        failed(outcome);
        setBusy(false);
        if (refusedAsUnattested(outcome.code))
          setTerminal({ command: { kind: 'atTerminal', call: step }, after: rest });
        return;
      }
      if (outcome.state === 'needsTerminal') {
        setProblem(AI_PART_COPY.notDone);
        setBusy(false);
        return;
      }
    }
    const outcome = await run({ kind: 'tenantJobs', word: tenant.word, job, value });
    setBusy(false);
    if (outcome.state !== 'applied') {
      if (outcome.state === 'failed') failed(outcome);
      else setProblem(AI_PART_COPY.notDone);
      await ai.reloadAll();
      return;
    }
    await ai.reloadAll();
    done();
  };

  /** Uses `value` for `job`, run on `account`, with a judge to set up first where one is needed. */
  const apply = (
    job: TenantJobName,
    value: string,
    account: AiAccountId,
    setup: JudgeSetupCall | null,
    done: () => void,
  ) => {
    const view = ai.accounts?.find((each) => each.id === account);
    const steps: Extract<Call, { kind: 'eventsAiEnable' } | JudgeSetupCall>[] = [
      ...(view !== undefined && aiEnabledIn(view, tenant.word)
        ? []
        : [{ kind: 'eventsAiEnable' as const, account, tenants: [tenant.word] }]),
      ...(setup === null ? [] : [setup]),
    ];
    void go(steps, job, value, done);
  };

  const atTerminal =
    terminal === null ? null : (
      <DoInTerminal
        command={terminal.command}
        onCancel={() => setTerminal(null)}
        onDone={() => {
          const { after } = terminal;
          setTerminal(null);
          setProblem(null);
          after();
        }}
      />
    );
  return { busy, problem, atTerminal, waitingAtTerminal: terminal !== null, apply };
}

/** A key typed in place (J1): a field React never holds, read once and handed to this Mac's keychain. */
function useKeyField(provider: string, onSaved: () => Promise<void>) {
  const bridge = useBridge();
  const field = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [terminal, setTerminal] = useState(false);
  const save = async (): Promise<boolean> => {
    if (!isKeyAccount(provider)) return false;
    const value = field.current?.value.trim() ?? '';
    // Read once, then gone from the window: the field is emptied before the key is even sent.
    if (field.current !== null) field.current.value = '';
    if (value === '') return false;
    if (setupsAtTerminal()) {
      setTerminal(true);
      return false;
    }
    setBusy(true);
    setProblem(null);
    try {
      const result = await bridge.providerKeySet(provider, value);
      if (result.status === 'failed') {
        setProblem([result.message, result.hint].filter(Boolean).join(' '));
        if (refusedAsUnattested(result.code)) setTerminal(true);
        return false;
      }
      await onSaved();
      return true;
    } catch (error) {
      setProblem(errorMessage(error));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { field, busy, problem, terminal, setTerminal, save };
}

/** The key's question: its field, where to get one, and where it is kept. */
function KeyQuestion({
  id,
  keyField,
  onTerminalDone,
}: {
  id: AiAccountId;
  keyField: ReturnType<typeof useKeyField>;
  onTerminalDone: () => void;
}) {
  const bridge = useBridge();
  const name = AI_ACCOUNT_WORDS[id].short;
  const page = isKeyAccount(id) && id !== 'anthropic' ? PROVIDERS_COPY.providers[id] : null;
  if (keyField.terminal && isKeyAccount(id))
    return (
      <JourneyQuestion title={AI_PART_COPY.addKey(name)}>
        <DoInTerminal
          command={{ kind: 'providerKeySet', provider: id }}
          asksForKey
          onCancel={() => keyField.setTerminal(false)}
          onDone={() => {
            keyField.setTerminal(false);
            onTerminalDone();
          }}
        />
      </JourneyQuestion>
    );
  return (
    <JourneyQuestion title={AI_PART_COPY.addKey(name)}>
      <Field name={`${id}-key`}>
        <FieldLabel>{AI_PART_COPY.keyField(name)}</FieldLabel>
        <PasswordInput
          ref={keyField.field}
          showReveal={false}
          autoComplete="off"
          spellCheck={false}
          placeholder={AI_PART_COPY.keyPlaceholder}
        />
      </Field>
      <span className="text-(length:--cue-text-ui) text-fg-muted">{AI_PART_COPY.keyKept}</span>
      {page === null || page.keys === null || page.getKey === null ? null : (
        <span>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              if (page.keys !== null) void bridge.openLink(page.keys).catch(() => undefined);
            }}
          >
            {`${page.getKey} ↗`}
          </Button>
        </span>
      )}
      {keyField.problem === null ? null : (
        <p role="alert" className="m-0 text-danger">
          <UntrustedText text={keyField.problem} />
        </p>
      )}
    </JourneyQuestion>
  );
}

/** What judging's journey reads from the part's reads. */
function factsOf(ai: AiHere): JudgingFacts {
  return { accounts: ai.accounts ?? [], routes: ai.routes, local: ai.local, ollama: ai.ollama };
}

/** The tag a hosted account wears in Which account?: its key added, or needed. */
function keyTag(accounts: readonly AiAccountView[], id: string): JourneyChoice['tag'] {
  return isReady(accounts, id)
    ? { words: AI_PART_COPY.keyAdded, tone: 'ok' }
    : { words: AI_PART_COPY.needsKey, tone: 'neutral' };
}

/** The tag an account wears in Which account?: a subscription signed in or not, a key added or needed. */
function accountTag(accounts: readonly AiAccountView[], id: string): JourneyChoice['tag'] {
  if (!isSubscription(id)) return keyTag(accounts, id);
  return isReady(accounts, id)
    ? { words: AI_PART_COPY.signedIn, tone: 'ok' }
    : { words: AI_PART_COPY.notSignedIn, tone: 'neutral' };
}

/** How Ollama stands, as Where should judging run? tags On this Mac. */
function ollamaTag(status: LocalModelStatus | null, loading: boolean): JourneyChoice['tag'] {
  if (status === null) return loading ? undefined : { words: AI_PART_COPY.ollamaNot, tone: 'neutral' };
  return status.state === 'ready'
    ? { words: AI_PART_COPY.ollamaRunning, tone: 'ok' }
    : { words: AI_PART_COPY.ollamaNot, tone: 'neutral' };
}

/**
 * Judging's journey (board `ai-journeys`): where it runs; on this Mac, Ollama while it isn't ready; through an AI account,
 * which, its key while it has none, and its model where it reaches more than one. Each answered step is ticked above with
 * Change; what is already true on this Mac is never asked. The last question's button uses it here.
 */
function JudgingJourney({
  tenant,
  ai,
  onClose,
  onDone,
}: {
  tenant: TenantViewV1;
  ai: AiHere;
  onClose: () => void;
  onDone: () => void;
}) {
  const facts = factsOf(ai);
  const [answers, setAnswers] = useState<JudgingAnswers>(NO_JUDGING_ANSWERS);
  const [draft, setDraft] = useState<string | null>(null);
  const finishing = useFinish(tenant, ai);
  const keyField = useKeyField(answers.account ?? '', ai.reloadAccounts);
  // Claude's and Codex's sign-in (owner decision 2026-11-18), as Describe it's journey runs it.
  const [openedAt, setOpenedAt] = useState<number | null>(null);
  const subscription = answers.account !== null && isSubscription(answers.account) ? answers.account : null;
  const signedInNow = subscription !== null && isReady(facts.accounts, subscription);
  const waiting = useCheckUntilSignedIn(openedAt, signedInNow, ai.askQuietly);
  const sign = useAiSignInHere({
    name: subscription === null ? '' : AI_ACCOUNT_WORDS[subscription].short,
    onSignedIn: ai.askQuietly,
    onTerminal: () => setOpenedAt(Date.now()),
  });
  const at = judgingAt(facts, answers);
  const accounts = judgingAccounts(facts.routes, facts.accounts, AI_ACCOUNT_IDS).filter((id) => id !== 'ollama');
  // The steps ahead, as they would be with the likeliest answers: the way through an account, the first account offered.
  const projected: JudgingAnswers = {
    ...answers,
    way: answers.way ?? 'account',
    account: answers.account ?? (answers.way === 'mac' ? null : (accounts[0] ?? null)),
  };
  const steps = judgingSteps(facts, answers.way === null || answers.account === null ? projected : answers);
  const shown: JudgingStep = at === 'end' ? (steps[steps.length - 1] ?? 'way') : at;
  const index = Math.max(0, steps.indexOf(shown));
  const nameOf = (id: string | null) =>
    asAccount(id) === null ? '' : AI_ACCOUNT_WORDS[asAccount(id) as AiAccountId].short;

  const back = (step: JudgingStep) => {
    setAnswers(judgingBackTo(step, answers));
    setDraft(null);
    setOpenedAt(null);
    sign.stop();
  };
  const done: JourneyDone[] = judgingSteps(facts, answers)
    .slice(0, judgingSteps(facts, answers).indexOf(shown))
    .flatMap((step): JourneyDone[] => {
      const change = () => back(step);
      switch (step) {
        case 'way':
          return [
            {
              id: 'way',
              label: AI_PART_COPY.done.way,
              value:
                answers.way === 'mac'
                  ? facts.ollama?.state === 'ready'
                    ? AI_PART_COPY.wayMacRunning
                    : AI_PART_COPY.wayMac
                  : AI_PART_COPY.wayAccount,
              onChange: change,
            },
          ];
        case 'account':
          return [
            {
              id: 'account',
              label: AI_PART_COPY.done.account,
              value:
                subscription !== null ? (
                  <UntrustedText text={accountLabel(subscription, facts.accounts)} />
                ) : !answers.keySaved && isReady(facts.accounts, answers.account ?? '') ? (
                  AI_PART_COPY.keyAlready(nameOf(answers.account))
                ) : (
                  nameOf(answers.account)
                ),
              onChange: change,
            },
          ];
        case 'signIn':
          return subscription === null
            ? []
            : [
                {
                  id: 'signIn',
                  label: AI_PART_COPY.done.signIn,
                  value: (
                    <UntrustedText
                      text={AI_PART_COPY.signedInAs(
                        accountEmail(subscription, facts.accounts) ?? accountName(subscription),
                      )}
                    />
                  ),
                  onChange: change,
                },
              ];
        case 'key':
          return [
            {
              id: 'key',
              label: AI_PART_COPY.done.key,
              value: AI_PART_COPY.keySaved(nameOf(answers.account)),
              onChange: change,
            },
          ];
        case 'model': {
          const route = facts.routes.find((each) => each.id === answers.route);
          return route === undefined
            ? []
            : [{ id: 'model', label: AI_PART_COPY.done.model, value: route.modelName, onChange: change }];
        }
        default:
          return [];
      }
    });

  /** The answers once the open step takes its draft. */
  const committed = (value: string | null): JudgingAnswers => {
    if (value === null) return answers;
    if (shown === 'way') return { ...NO_JUDGING_ANSWERS, way: value === 'mac' ? 'mac' : 'account' };
    if (shown === 'account')
      return {
        ...answers,
        account: value,
        keySaved: false,
        signingIn: isSubscription(value) && !isReady(facts.accounts, value),
        route: null,
      };
    if (shown === 'model') return { ...answers, route: value };
    return answers;
  };
  const suggestedRoute = (through: readonly JudgeRouteRow[]): string | null =>
    through.find((route) => routeSetUp(route, ai.kinds, ai.judges))?.id ?? through[0]?.id ?? null;

  /** Ends the journey with these answers: what judging is set to, the judge to set up first, and the account. */
  const finish = (final: JudgingAnswers) => {
    const route = judgingRoute(facts, final);
    if (route === null) return;
    if (final.way === 'mac') {
      const setup: JudgeSetupCall | null = localSetUp(ai.kinds, ai.judges)
        ? null
        : { kind: 'judgeSetup', judgeKind: 'local-endpoint', url: OLLAMA_URL, model: facts.ollama?.model ?? 'nimble' };
      finishing.apply('judging', route, 'ollama', setup, onDone);
      return;
    }
    const hosted = facts.routes.find((each) => each.id === route);
    const account = asAccount(hosted === undefined ? null : routeAccount(hosted));
    if (hosted === undefined || account === null) return;
    const setup: JudgeSetupCall | null = routeSetUp(hosted, ai.kinds, ai.judges)
      ? null
      : { kind: 'judgeSetup', judgeKind: hosted.kind, route: hosted.id };
    finishing.apply('judging', route, account, setup, onDone);
  };

  // The open question's draft, preset where there is an obvious one: what judging is set to now, or the suggested model.
  const value =
    draft ??
    (shown === 'model'
      ? suggestedRoute(routesThrough(facts.routes, answers.account))
      : shown === 'account'
        ? (accounts.find((id) => isReady(facts.accounts, id)) ?? null)
        : null);
  const next = committed(value);
  const last =
    value !== null && judgingAt(facts, next) === 'end' && shown !== 'key' && shown !== 'ollama' && shown !== 'signIn';

  let question: ReactNode = null;
  let primary: ReactNode = null;
  if (shown === 'way') {
    question = (
      <JourneyQuestion
        title={AI_PART_COPY.where}
        info={<InfoPopover term={AI_PART_COPY.jobs.judging} sentences={JOB_INFO.judging} />}
      >
        <JourneyChoices
          label={AI_PART_COPY.where}
          value={value}
          onPick={setDraft}
          choices={[
            ...(facts.local === null
              ? []
              : [
                  {
                    value: 'mac',
                    label: AI_PART_COPY.mac,
                    sub: AI_PART_COPY.macSub,
                    tag: ollamaTag(facts.ollama, ai.ollamaLoading),
                  },
                ]),
            {
              value: 'account',
              label: AI_PART_COPY.account,
              sub: AI_PART_COPY.accountSub,
              tag:
                accounts[0] !== undefined && isReady(facts.accounts, accounts[0])
                  ? { words: AI_PART_COPY.isReady(nameOf(accounts[0])), tone: 'ok' }
                  : accounts[0] !== undefined && isSubscription(accounts[0])
                    ? { words: AI_PART_COPY.notSignedIn, tone: 'neutral' }
                    : { words: AI_PART_COPY.needsKey, tone: 'neutral' },
            },
          ]}
        />
      </JourneyQuestion>
    );
  } else if (shown === 'ollama') {
    const words = facts.ollama === null ? null : localStatusWords(facts.ollama, 'row');
    question = (
      <JourneyQuestion
        title={
          facts.ollama?.state === 'nothing-answering' || facts.ollama === null
            ? AI_PART_COPY.ollamaNot
            : AI_PART_COPY.ollamaTitle
        }
      >
        <div
          data-slot="ollama-state"
          className="flex flex-col gap-(--cue-space-3) rounded-surface border border-border bg-bg px-(--cue-space-4) py-(--cue-space-3)"
        >
          {words === null || facts.ollama?.state === 'nothing-answering' ? null : (
            <span className="text-fg">
              <UntrustedText text={words.says} />
            </span>
          )}
          {words?.todo == null ? null : (
            <span className="text-(length:--cue-text-ui) text-fg-muted">
              <UntrustedText text={words.todo} />
            </span>
          )}
          <span className="flex flex-wrap gap-(--cue-space-2)">
            <Button size="sm" variant="primary" loading={ai.ollamaLoading} onClick={() => void ai.reloadOllama()}>
              {AI_PART_COPY.checkAgain}
            </Button>
          </span>
        </div>
        <span>
          <Button size="sm" variant="ghost" onClick={() => setAnswers({ ...NO_JUDGING_ANSWERS, way: 'account' })}>
            {AI_PART_COPY.useAccount}
          </Button>
        </span>
      </JourneyQuestion>
    );
  } else if (shown === 'account') {
    question = (
      <JourneyQuestion title={AI_PART_COPY.which}>
        <JourneyChoices
          label={AI_PART_COPY.which}
          value={value}
          onPick={setDraft}
          choices={accounts.map((id) => {
            const named = asAccount(id);
            const models = [...new Set(routesThrough(facts.routes, id).map((route) => route.modelName))].join(', ');
            return {
              value: id,
              ...(named !== null && isSubscription(named)
                ? accountChoice(named, facts.accounts, models)
                : { label: nameOf(id), sub: models }),
              tag: accountTag(facts.accounts, id),
            };
          })}
        />
      </JourneyQuestion>
    );
  } else if (shown === 'key' && answers.account !== null) {
    const id = asAccount(answers.account);
    question =
      id === null ? null : (
        <KeyQuestion
          id={id}
          keyField={keyField}
          onTerminalDone={() => {
            void ai.reloadAccounts();
            setAnswers({ ...answers, keySaved: true });
          }}
        />
      );
  } else if (shown === 'signIn' && subscription !== null) {
    const watchingTerminal = sign.here.at === 'terminal' && waiting.watching;
    const name = AI_ACCOUNT_WORDS[subscription].short;
    question = (
      <JourneyQuestion title={AI_PART_COPY.signInTo(name)}>
        {signedInNow ? (
          <JourneyTicked>
            <UntrustedText
              text={AI_PART_COPY.signedInAs(accountEmail(subscription, facts.accounts) ?? accountName(subscription))}
            />
          </JourneyTicked>
        ) : sign.here.at === 'running' || sign.here.at === 'checking' || sign.here.at === 'failed' ? (
          <AiSignInHereView sign={sign} name={name} />
        ) : watchingTerminal ? (
          <JourneyWaiting title={AI_PART_COPY.waiting} sub={AI_PART_COPY.waitingWhere} />
        ) : (
          <span>
            <Button variant="secondary" onClick={() => void sign.start(subscription)}>
              {AI_PART_COPY.signIn}
            </Button>
          </span>
        )}
      </JourneyQuestion>
    );
  } else if (shown === 'model') {
    const through = routesThrough(facts.routes, answers.account);
    const suggested = suggestedRoute(through);
    question = (
      <JourneyQuestion title={AI_PART_COPY.model}>
        <JourneyChoices
          label={AI_PART_COPY.model}
          value={value}
          onPick={setDraft}
          choices={through.map((route) => ({
            value: route.id,
            label: route.modelName,
            tag: route.id === suggested ? { words: AI_PART_COPY.suggested, tone: 'accent' } : undefined,
          }))}
        />
      </JourneyQuestion>
    );
  }

  // The key's step ends the journey where no model is left to choose.
  const keyLast = shown === 'key' && judgingAt(facts, { ...answers, keySaved: true }) === 'end';
  if (shown === 'key') {
    primary = (
      <Button
        variant="primary"
        loading={keyField.busy || finishing.busy}
        disabled={keyField.terminal}
        onClick={async () => {
          if (!(await keyField.save())) return;
          const saved = { ...answers, keySaved: true };
          setAnswers(saved);
          if (keyLast) finish(saved);
        }}
      >
        {keyLast ? AI_PART_COPY.saveAndUse(tenant.label) : AI_PART_COPY.saveKey}
      </Button>
    );
  } else if (shown === 'signIn') {
    // Signed in, the journey goes on: to its model where there is more than one, else it is used here.
    const ends = !judgingSteps(facts, answers).includes('model');
    primary = (
      <Button
        variant="primary"
        disabled={!signedInNow || finishing.waitingAtTerminal}
        loading={finishing.busy}
        onClick={() => {
          setDraft(null);
          if (judgingAt(facts, answers) === 'end') finish(answers);
        }}
      >
        {ends ? <UntrustedText text={AI_PART_COPY.applyHere(tenant.label)} /> : AI_PART_COPY.next}
      </Button>
    );
  } else if (shown !== 'ollama') {
    primary = (
      <Button
        variant="primary"
        disabled={value === null || finishing.waitingAtTerminal}
        loading={finishing.busy}
        onClick={() => {
          setAnswers(next);
          setDraft(null);
          if (last) finish(next);
        }}
      >
        {last ? <UntrustedText text={AI_PART_COPY.applyHere(tenant.label)} /> : AI_PART_COPY.next}
      </Button>
    );
  }
  const chosen = last ? facts.routes.find((route) => route.id === judgingRoute(facts, next)) : undefined;
  // A subscription says one line once it is chosen, in place of where a message goes (owner decision 2026-11-18).
  const notice = judgingNotice(
    facts.routes,
    shown === 'account' ? value : shown === 'signIn' ? answers.account : (chosen?.aiAccount ?? null),
  );

  return (
    <JourneyShell
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={<UntrustedText text={AI_PART_COPY.titles.judging(tenant.label)} />}
      step={index + 1}
      of={Math.max(steps.length, index + 1)}
      done={done}
      actions={
        <>
          {index > 0 ? (
            <Button variant="secondary" disabled={finishing.busy} onClick={() => back(steps[index - 1] ?? 'way')}>
              {AI_PART_COPY.back}
            </Button>
          ) : (
            <Button variant="secondary" onClick={onClose}>
              {AI_PART_COPY.cancel}
            </Button>
          )}
          {primary}
        </>
      }
    >
      <div className="flex flex-col gap-(--cue-space-4)">
        {question}
        {notice !== null ? (
          <p data-slot="judging-notice" className="m-0 text-(length:--cue-text-ui) text-fg-muted">
            <UntrustedText text={notice} />
          </p>
        ) : chosen === undefined ? null : (
          <p data-slot="where-goes" className="m-0 text-(length:--cue-text-ui) text-fg-muted">
            <UntrustedText text={chosen.destination} />
          </p>
        )}
        {finishing.atTerminal}
        {finishing.problem === null ? null : (
          <p role="alert" className="m-0 text-danger">
            <UntrustedText text={finishing.problem} />
          </p>
        )}
      </div>
    </JourneyShell>
  );
}

/**
 * Describe it's and Analyse's journey: what runs it, then its sign-in or its key while it has neither (board
 * `ai-journeys` Describe it, Analyse · key in place). A sign-in opens the program's own in Terminal for now, and the step
 * notices by itself when it is done.
 */
function PickJourney({
  job,
  tenant,
  ai,
  onClose,
  onDone,
}: {
  job: 'describe' | 'analyse';
  tenant: TenantViewV1;
  ai: AiHere;
  onClose: () => void;
  onDone: () => void;
}) {
  const accounts = ai.accounts ?? [];
  const [answers, setAnswers] = useState<PickAnswers>(NO_PICK_ANSWERS);
  const [draft, setDraft] = useState<string | null>(null);
  const [openedAt, setOpenedAt] = useState<number | null>(null);
  const finishing = useFinish(tenant, ai);
  const keyField = useKeyField(answers.who ?? '', ai.reloadAccounts);
  const at = pickAt(accounts, answers);
  const can = JOB_CAN[job];
  const current = asAccount(tenant.jobs[job]);
  // Preset: what the job runs on now, or else the first key that is ready. A local Claude or Codex is listed first but
  // never preset: running on the person's own plan is only ever their pick (security review of 43e51afb, LOW 4).
  const value =
    draft ??
    (at === 'who' ? (current ?? can.find((id) => !isSubscription(id) && isReady(accounts, id)) ?? null) : null);
  const projectedWho = answers.who ?? (value === null ? null : asAccount(value));
  const steps = pickSteps(accounts, { ...answers, who: projectedWho });
  const shown = at === 'end' ? (steps[steps.length - 1] ?? 'who') : at;
  const index = Math.max(0, steps.indexOf(shown));
  const who = answers.who;
  const signedIn = who !== null && isReady(accounts, who);
  const waiting = useCheckUntilSignedIn(openedAt, signedIn, ai.askQuietly);
  const name = (id: AiAccountId) => AI_ACCOUNT_WORDS[id].short;
  // Signed in from the app on a Mac (DA17): the program is asked again once the run ends; at a terminal elsewhere,
  // watched for as before.
  const sign = useAiSignInHere({
    name: who === null ? '' : name(who),
    onSignedIn: ai.askQuietly,
    onTerminal: () => setOpenedAt(Date.now()),
  });

  const finish = (id: AiAccountId) => finishing.apply(job, id, id, null, onDone);
  const done: JourneyDone[] =
    shown === 'who' || who === null
      ? []
      : [
          {
            id: 'who',
            label: AI_PART_COPY.done.who,
            value: <UntrustedText text={accountLabel(who, accounts)} />,
            onChange: () => {
              setAnswers(NO_PICK_ANSWERS);
              setDraft(null);
              setOpenedAt(null);
              sign.stop();
            },
          },
        ];

  let question: ReactNode = null;
  let primary: ReactNode = null;
  if (shown === 'who') {
    const title = job === 'describe' ? AI_PART_COPY.describeWho : AI_PART_COPY.analyseWho;
    const chosen = value === null ? null : asAccount(value);
    const ends = chosen !== null && isReady(accounts, chosen);
    question = (
      <JourneyQuestion title={title} info={<InfoPopover term={AI_PART_COPY.jobs[job]} sentences={JOB_INFO[job]} />}>
        <JourneyChoices
          label={title}
          value={value}
          onPick={setDraft}
          choices={can.map((id) => ({
            value: id,
            ...accountChoice(id, accounts, AI_ACCOUNT_WORDS[id].sub),
            tag: isSubscription(id)
              ? isReady(accounts, id)
                ? { words: AI_PART_COPY.signedIn, tone: 'ok' as const }
                : { words: AI_PART_COPY.notSignedIn, tone: 'neutral' as const }
              : keyTag(accounts, id),
          }))}
        />
      </JourneyQuestion>
    );
    primary = (
      <Button
        variant="primary"
        disabled={chosen === null || finishing.waitingAtTerminal}
        loading={finishing.busy}
        onClick={() => {
          if (chosen === null) return;
          setAnswers({ who: chosen, ready: false });
          setDraft(null);
          if (ends) finish(chosen);
        }}
      >
        {ends ? <UntrustedText text={AI_PART_COPY.applyHere(tenant.label)} /> : AI_PART_COPY.next}
      </Button>
    );
  } else if (shown === 'key' && who !== null) {
    question = (
      <KeyQuestion
        id={who}
        keyField={keyField}
        onTerminalDone={() => {
          void ai.reloadAccounts();
          setAnswers({ who, ready: true });
        }}
      />
    );
    primary = (
      <Button
        variant="primary"
        loading={keyField.busy || finishing.busy}
        disabled={keyField.terminal || finishing.waitingAtTerminal}
        onClick={async () => {
          if (answers.ready) {
            finish(who);
            return;
          }
          if (!(await keyField.save())) return;
          setAnswers({ who, ready: true });
          finish(who);
        }}
      >
        <UntrustedText text={AI_PART_COPY.saveAndUse(tenant.label)} />
      </Button>
    );
  } else if (shown === 'signIn' && who !== null && isSubscription(who)) {
    const watchingTerminal = sign.here.at === 'terminal' && waiting.watching;
    question = (
      <JourneyQuestion title={AI_PART_COPY.signInTo(name(who))}>
        {signedIn ? (
          <JourneyTicked>
            <UntrustedText text={AI_PART_COPY.signedInAs(accountEmail(who, accounts) ?? accountName(who))} />
          </JourneyTicked>
        ) : sign.here.at === 'running' || sign.here.at === 'checking' || sign.here.at === 'failed' ? (
          <AiSignInHereView sign={sign} name={name(who)} />
        ) : watchingTerminal ? (
          <JourneyWaiting title={AI_PART_COPY.waiting} sub={AI_PART_COPY.waitingWhere} />
        ) : (
          <span>
            <Button variant="secondary" onClick={() => void sign.start(who)}>
              {AI_PART_COPY.signIn}
            </Button>
          </span>
        )}
      </JourneyQuestion>
    );
    primary = (
      <Button
        variant="primary"
        disabled={!signedIn || finishing.waitingAtTerminal}
        loading={finishing.busy}
        onClick={() => {
          setAnswers({ who, ready: true });
          finish(who);
        }}
      >
        <UntrustedText text={AI_PART_COPY.applyHere(tenant.label)} />
      </Button>
    );
  }

  return (
    <JourneyShell
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={<UntrustedText text={AI_PART_COPY.titles[job](tenant.label)} />}
      step={index + 1}
      of={Math.max(steps.length, index + 1)}
      done={done}
      actions={
        <>
          {index > 0 ? (
            <Button
              variant="secondary"
              disabled={finishing.busy}
              onClick={() => {
                setAnswers(NO_PICK_ANSWERS);
                setDraft(null);
              }}
            >
              {AI_PART_COPY.back}
            </Button>
          ) : (
            <Button variant="secondary" onClick={onClose}>
              {AI_PART_COPY.cancel}
            </Button>
          )}
          {primary}
        </>
      }
    >
      <div className="flex flex-col gap-(--cue-space-4)">
        {question}
        {finishing.atTerminal}
        {finishing.problem === null ? null : (
          <p role="alert" className="m-0 text-danger">
            <UntrustedText text={finishing.problem} />
          </p>
        )}
      </div>
    </JourneyShell>
  );
}

/**
 * Stop using it here (board `ai-journeys` Stop using it here): what stops, before anything does. The job is cleared here;
 * where no other job here runs on the same AI account, the account is taken out of this workspace too, and the workflows
 * that use it here stop — listed first, as taking one out always lists them.
 */
function StopSheet({
  job,
  tenant,
  ai,
  onClose,
  onStopped,
}: {
  job: TenantJobName;
  tenant: TenantViewV1;
  ai: AiHere;
  onClose: () => void;
  onStopped: () => void;
}) {
  const { run } = useChange();
  const now = ai.jobs[job];
  const account = now.account;
  const name = account === null ? '' : AI_ACCOUNT_WORDS[account].short;
  // Taken out only where nothing else here runs on it.
  const alone = account !== null && JOBS.every((other) => other === job || ai.jobs[other].account !== account);
  const view = ai.accounts?.find((each) => each.id === account);
  const takesOut = alone && view !== undefined && aiEnabledIn(view, tenant.word);
  const uses = useCall<unknown>(
    takesOut && account !== null ? { kind: 'eventsAiUses', account, tenant: tenant.word } : null,
  );
  const flows: readonly StoppingWorkflow[] | null = !takesOut
    ? []
    : uses.result.state === 'ready'
      ? readStopping(uses.result.value)
      : null;
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [terminal, setTerminal] = useState<TerminalCommand | null>(null);
  const failed = (outcome: { message: string; hint: string | null }) =>
    setProblem([outcome.message, outcome.hint].filter(Boolean).join(' '));

  const stop = async () => {
    if (account === null) return;
    setBusy(true);
    setProblem(null);
    const cleared = await run({ kind: 'tenantJobs', word: tenant.word, job });
    if (cleared.state !== 'applied') {
      if (cleared.state === 'failed') failed(cleared);
      setBusy(false);
      return;
    }
    if (takesOut) {
      const call = { kind: 'eventsAiDisable' as const, account, tenants: [tenant.word] };
      if (setupsAtTerminal()) {
        setBusy(false);
        setTerminal({ kind: 'atTerminal', call });
        return;
      }
      const outcome = await run(call);
      if (outcome.state === 'failed') {
        failed(outcome);
        setBusy(false);
        if (refusedAsUnattested(outcome.code)) setTerminal({ kind: 'atTerminal', call });
        await ai.reloadAll();
        return;
      }
    }
    await ai.reloadAll();
    setBusy(false);
    onStopped();
  };
  // What would stop must be known before anything does: where it could not be read, nothing is offered.
  const unknown = takesOut && flows === null;
  return (
    <StopsSheet
      title={AI_PART_COPY.stopTitle(AI_PART_COPY.forJob(name, AI_PART_COPY.jobs[job]), tenant.label)}
      flows={(flows ?? []).map((flow) => ({ name: flow.ruleId, line: usesLine(flow, name) }))}
      nothing={unknown ? '' : AI_PART_COPY.nothingStops[job]}
      note={takesOut ? AI_PART_COPY.takesOut(name, tenant.label) : undefined}
      loading={takesOut && uses.result.state === 'loading'}
      keep={AI_PART_COPY.keepIt}
      confirm={
        unknown
          ? undefined
          : flows === null || flows.length === 0
            ? AI_PART_COPY.stopIt
            : AI_PART_COPY.stopItAnd(flows.length)
      }
      busy={busy}
      problem={problem ?? (takesOut && uses.result.state === 'error' ? uses.result.message : null)}
      onConfirm={() => void stop()}
      onClose={onClose}
    >
      {terminal === null ? null : (
        <DoInTerminal
          command={terminal}
          onCancel={() => setTerminal(null)}
          onDone={() => {
            setTerminal(null);
            void ai.reloadAll().then(onStopped);
          }}
        />
      )}
    </StopsSheet>
  );
}
