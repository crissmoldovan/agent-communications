/**
 * Add an AI account (screens rework design 2026-11-16, J1; board `ai-accounts.html` Add): what it is — a subscription,
 * a key, or this Mac's model server — then its sign-in or its key, then where to use it. A subscription signs in with
 * its own program, from the app on a Mac (DA17) and at a terminal elsewhere, and the step notices by itself; a key is
 * typed into a field React never holds and goes to this Mac's keychain. Choosing what a job runs on stays in each workspace's
 * AI part (S2): the last step only opens it.
 */
import { Button, Field, FieldLabel, PasswordInput } from '@cueplusplus/ui';
import { type ReactNode, useRef, useState } from 'react';
import { useBridge } from '../../bridge-context.tsx';
import { DoInTerminal, refusedAsUnattested, setupsAtTerminal } from '../../components/DoInTerminal.tsx';
import { type JourneyDone, JourneyShell } from '../../components/Journey.tsx';
import {
  type JourneyChoice,
  JourneyChoices,
  JourneyQuestion,
  JourneyTicked,
  JourneyWaiting,
} from '../../components/JourneyParts.tsx';
import { TerminalResult } from '../../components/TerminalResult.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { type AiAccountId, errorMessage } from '../../ipc.ts';
import type { AiAccountView } from '../../tenants.ts';
import { AiSignInHereView, useAiSignInHere } from '../accounts/sign-in-here.tsx';
import { AI_PART_COPY } from './AiPart.tsx';
import { AI_ACCOUNT_WORDS } from './ai-account-words.ts';
import { isKeyAccount, isSubscription, JOB_CAN } from './ai-jobs.ts';
import { useOpenWorkspacePart, useTenantView } from './TenantProvider.tsx';
import { TenantTile } from './TenantRow.tsx';
import { useCheckUntilSignedIn } from './use-ai-accounts.ts';

export const ADD_AI_COPY = {
  title: 'Add an AI account',
  what: 'What are you adding?',
  subscriptions: 'Subscriptions',
  keys: 'Keys',
  thisMac: 'On this Mac',
  signedInAlready: 'Signed in already',
  addedAlready: 'Added already',
  subs: {
    claude: 'Your Claude subscription',
    codex: 'Your ChatGPT subscription',
    openrouter: 'Many models, one key',
    openai: 'GPT-6 Luna',
    vercel: 'Jev, Decider',
    typesafe: 'Jev',
    anthropic: 'Claude models by key',
    ollama: 'Runs models on this Mac',
  },
  kind: 'Adding',
  signIn: 'Finish signing in',
  signInButton: 'Sign in…',
  openAgain: 'Open it again',
  waiting: 'Waiting for you…',
  waitingWhere: 'In Terminal. This goes on by itself when you’re done.',
  signedIn: 'Signed in',
  key: (name: string) => `Add your ${name} key`,
  keyField: (name: string) => `${name} key`,
  keyPlaceholder: 'Paste it here',
  keyKept: 'Kept in this Mac’s keychain.',
  save: 'Save it',
  keyAdded: (name: string) => `${name} key added`,
  use: 'Use it somewhere?',
  inPlace: (job: string, where: string) => `${job} in ${where}`,
  openAi: 'Open ›',
  notNow: 'Not now',
  next: 'Next',
  back: 'Back',
  cancel: 'Cancel',
} as const;

const SUBSCRIPTIONS: readonly AiAccountId[] = ['claude', 'codex'];
const KEYS: readonly AiAccountId[] = ['openrouter', 'openai', 'vercel', 'typesafe', 'anthropic'];

/**
 * The journey. `start` opens it at an account already chosen (a subscription's Sign in…); `onDone` opens that account's
 * page beside the list.
 */
export function AddAiAccountJourney({
  accounts,
  start,
  askQuietly,
  reload,
  onClose,
  onDone,
}: {
  accounts: readonly AiAccountView[];
  start: AiAccountId | null;
  askQuietly: () => Promise<unknown>;
  reload: () => Promise<void>;
  onClose: () => void;
  onDone: (id: AiAccountId) => void;
}) {
  const bridge = useBridge();
  const { current } = useTenantView();
  const openPart = useOpenWorkspacePart();
  const [draft, setDraft] = useState<AiAccountId | null>(start);
  const [picked, setPicked] = useState<AiAccountId | null>(start);
  const [ready, setReady] = useState(false);
  const [openedAt, setOpenedAt] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [terminal, setTerminal] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const has = (id: AiAccountId) => accounts.some((account) => account.id === id && account.hasCredential === true);
  const signedIn = picked !== null && isSubscription(picked) && has(picked);
  const waiting = useCheckUntilSignedIn(openedAt, signedIn, askQuietly);
  const name = picked === null ? '' : AI_ACCOUNT_WORDS[picked].short;
  const sign = useAiSignInHere({ name, onSignedIn: askQuietly, onTerminal: () => setOpenedAt(Date.now()) });
  const opened = sign.here.at === 'terminal' ? sign.here.opened : null;

  // Where to use it is offered only where there is a workspace to open: in All, the journey ends with its sign-in or key.
  const somewhere = current !== null && openPart !== null;
  const at: 'pick' | 'ready' | 'use' = picked === null ? 'pick' : ready ? 'use' : 'ready';
  const step = picked === null ? 1 : !ready ? 2 : 3;
  const finish = () => {
    if (picked === null) return;
    if (somewhere) setReady(true);
    else onDone(picked);
  };

  const restart = () => {
    setPicked(null);
    setDraft(null);
    setReady(false);
    sign.stop();
    setOpenedAt(null);
    setProblem(null);
    setTerminal(false);
  };
  const signIn = async () => {
    if (picked === null || !isSubscription(picked)) return;
    setProblem(null);
    await sign.start(picked);
  };
  const saveKey = async () => {
    if (picked === null || !isKeyAccount(picked)) return;
    const value = field.current?.value.trim() ?? '';
    // Read once, then gone from the window: the field is emptied before the key is even sent.
    if (field.current !== null) field.current.value = '';
    if (value === '') return;
    if (setupsAtTerminal()) {
      setTerminal(true);
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      const result = await bridge.providerKeySet(picked, value);
      if (result.status === 'failed') {
        setProblem([result.message, result.hint].filter(Boolean).join(' '));
        if (refusedAsUnattested(result.code)) setTerminal(true);
        return;
      }
      await reload();
      finish();
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const group = (ids: readonly AiAccountId[]): JourneyChoice[] =>
    ids.map((id) => {
      const already = id === 'ollama' || has(id);
      return {
        value: id,
        label: AI_ACCOUNT_WORDS[id].short,
        sub: already
          ? isSubscription(id)
            ? ADD_AI_COPY.signedInAlready
            : ADD_AI_COPY.addedAlready
          : ADD_AI_COPY.subs[id as keyof typeof ADD_AI_COPY.subs],
        tile: <TenantTile>{AI_ACCOUNT_WORDS[id].tile}</TenantTile>,
        disabled: already,
      };
    });

  const done: JourneyDone[] = [
    ...(picked === null ? [] : [{ id: 'kind', label: ADD_AI_COPY.kind, value: name, onChange: restart }]),
    ...(!ready || picked === null
      ? []
      : [
          {
            id: 'ready',
            label: isSubscription(picked) ? ADD_AI_COPY.signedIn : ADD_AI_COPY.keys,
            value: isSubscription(picked) ? name : ADD_AI_COPY.keyAdded(name),
          },
        ]),
  ];

  let question: ReactNode = null;
  let actions: ReactNode = null;
  if (at === 'pick') {
    question = (
      <JourneyQuestion title={ADD_AI_COPY.what}>
        {(
          [
            [ADD_AI_COPY.subscriptions, SUBSCRIPTIONS],
            [ADD_AI_COPY.keys, KEYS],
            [ADD_AI_COPY.thisMac, ['ollama'] as const],
          ] as const
        ).map(([caption, ids]) => (
          <div key={caption} className="flex flex-col gap-(--cue-space-2)">
            <span className="font-medium text-(length:--cue-text-label) text-fg-muted">{caption}</span>
            <JourneyChoices
              tiles
              label={caption}
              value={draft}
              onPick={(value) => setDraft(value as AiAccountId)}
              choices={group(ids)}
            />
          </div>
        ))}
      </JourneyQuestion>
    );
    actions = (
      <>
        <Button variant="secondary" onClick={onClose}>
          {ADD_AI_COPY.cancel}
        </Button>
        <Button variant="primary" disabled={draft === null} onClick={() => setPicked(draft)}>
          {ADD_AI_COPY.next}
        </Button>
      </>
    );
  } else if (at === 'ready' && picked !== null && isSubscription(picked)) {
    question = (
      <JourneyQuestion title={ADD_AI_COPY.signIn}>
        {signedIn ? (
          <JourneyTicked>{ADD_AI_COPY.signedIn}</JourneyTicked>
        ) : sign.here.at === 'running' || sign.here.at === 'checking' || sign.here.at === 'failed' ? (
          <AiSignInHereView sign={sign} name={name} />
        ) : opened === null ? (
          <span>
            <Button variant="primary" onClick={() => void signIn()}>
              {ADD_AI_COPY.signInButton}
            </Button>
          </span>
        ) : (
          <JourneyWaiting title={ADD_AI_COPY.waiting} sub={waiting.watching ? ADD_AI_COPY.waitingWhere : undefined}>
            <span>
              <Button size="sm" variant="ghost" onClick={() => void signIn()}>
                {ADD_AI_COPY.openAgain}
              </Button>
            </span>
          </JourneyWaiting>
        )}
        {opened === null ? null : <TerminalResult outcome={opened} />}
      </JourneyQuestion>
    );
    actions = (
      <>
        <Button variant="secondary" onClick={restart}>
          {ADD_AI_COPY.back}
        </Button>
        <Button variant="primary" disabled={!signedIn} onClick={finish}>
          {ADD_AI_COPY.next}
        </Button>
      </>
    );
  } else if (at === 'ready' && picked !== null && isKeyAccount(picked)) {
    question = (
      <JourneyQuestion title={ADD_AI_COPY.key(name)}>
        {terminal ? (
          <DoInTerminal
            command={{ kind: 'providerKeySet', provider: picked }}
            asksForKey
            onCancel={() => setTerminal(false)}
            onDone={() => {
              setTerminal(false);
              void reload().then(finish);
            }}
          />
        ) : (
          <>
            <Field name={`${picked}-key`}>
              <FieldLabel>{ADD_AI_COPY.keyField(name)}</FieldLabel>
              <PasswordInput
                ref={field}
                showReveal={false}
                autoComplete="off"
                spellCheck={false}
                placeholder={ADD_AI_COPY.keyPlaceholder}
              />
            </Field>
            <span className="text-(length:--cue-text-ui) text-fg-muted">{ADD_AI_COPY.keyKept}</span>
          </>
        )}
      </JourneyQuestion>
    );
    actions = (
      <>
        <Button variant="secondary" onClick={restart}>
          {ADD_AI_COPY.back}
        </Button>
        <Button variant="primary" loading={busy} disabled={terminal} onClick={() => void saveKey()}>
          {ADD_AI_COPY.save}
        </Button>
      </>
    );
  } else if (at === 'use' && picked !== null) {
    const jobs = (['describe', 'analyse'] as const).filter((job) => JOB_CAN[job].includes(picked));
    const judging = isKeyAccount(picked) && picked !== 'anthropic';
    const shown = [...(judging ? (['judging'] as const) : []), ...jobs];
    question = (
      <JourneyQuestion title={ADD_AI_COPY.use}>
        {!somewhere || current === null ? null : (
          <ul className="m-0 flex list-none flex-col p-0">
            {shown.map((job) => (
              <li
                key={job}
                data-use={job}
                className="flex min-w-0 items-center gap-(--cue-space-3) border-border border-t py-(--cue-space-2) first:border-t-0"
              >
                <span className="min-w-0 flex-1 truncate text-fg">
                  <UntrustedText text={ADD_AI_COPY.inPlace(AI_PART_COPY.jobs[job], current.label)} />
                </span>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    onClose();
                    openPart('ai');
                  }}
                >
                  {ADD_AI_COPY.openAi}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </JourneyQuestion>
    );
    actions = (
      <Button variant="primary" onClick={() => onDone(picked)}>
        {ADD_AI_COPY.notNow}
      </Button>
    );
  }

  return (
    <JourneyShell
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={ADD_AI_COPY.title}
      step={step}
      of={somewhere ? 3 : 2}
      done={done}
      actions={actions}
    >
      <div className="flex flex-col gap-(--cue-space-4)">
        {question}
        {problem === null ? null : (
          <p role="alert" className="m-0 text-danger">
            <UntrustedText text={problem} />
          </p>
        )}
      </div>
    </JourneyShell>
  );
}
