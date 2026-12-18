/**
 * Add workspace (design 2026-11-06-workspaces §11, WS37; screens rework design 2026-11-16, J1; board `workspaces.html`
 * Add): a journey. How to start; an empty one needs only what it is called; from a file, the file, what it brings with
 * the approval core asks for, and what is left to connect.
 *
 * The app holds a path and never the file's contents, because the file holds a client secret: Rust's dialog or the small
 * drop window gives the path, and `org add` reads it, at prepare and again at the claim. Nothing here takes a drop: the
 * main window takes no files. What it brings is `org add`'s own preview, approved in the app where the app is attested.
 * Connecting what is left stays on the workspace's Set up until it is done.
 */
import { Button, Chip, Field, FieldError, FieldLabel, Input, Panel } from '@cueplusplus/ui';
import { type ReactNode, useEffect, useState } from 'react';
import { useBridge } from '../../bridge-context.tsx';
import { ChangeApproveCard } from '../../components/ChangePreview.tsx';
import { type JourneyDone, JourneyShell } from '../../components/Journey.tsx';
import { JourneyChoices, JourneyQuestion } from '../../components/JourneyParts.tsx';
import type { PageHelpContent } from '../../components/PageHelp.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { useAppData } from '../../data.tsx';
import { isTenantWord } from '../../grammar.ts';
import { useCall } from '../../hooks/use-call.ts';
import { type ChangeOutcome, useChange } from '../../hooks/use-change.ts';
import { useReloadOnReturn } from '../../hooks/use-reload-on-return.ts';
import { errorMessage, type TerminalOutcome } from '../../ipc.ts';
import {
  fileAndFolder,
  fingerprintOf,
  type OrgViewV1,
  type PendingProfileV1,
  type ProfileBringsV1,
  readOrgView,
  readPendingProfile,
  type TenantViewV1,
} from '../../tenants.ts';
import { useApprovesHere } from '../accounts/change-flow.tsx';
import { SignInHereView, signingIn, useSignInHere } from '../accounts/sign-in-here.tsx';
import { useTenantView } from './TenantProvider.tsx';
import { type RowTone, TenantGroup, TenantRow, TenantTile } from './TenantRow.tsx';

export const ADD_WORKSPACE_COPY = {
  title: 'Add workspace',
  steps: { pick: 'Pick the profile file', check: 'Check what it brings', connect: 'Connect what’s left' },
  how: 'Start',
  howTitle: 'How do you want to start?',
  fromFile: 'From a file your organisation gave you',
  fromFileSub: 'Its sign-ins and apps come with it',
  fromFileDone: 'From a profile file',
  emptyChoice: 'Start empty',
  emptySub: 'Just a name',
  more: 'More',
  cancel: 'Cancel',
  choose: 'Choose file…',
  drop: 'Drag it in…',
  remove: 'Remove',
  next: 'Next',
  emptyWord: 'Its word',
  emptyName: 'What is it called?',
  emptyMake: 'Make it',
  notMade: 'It was not made.',
  brings: 'What the profile brings',
  bringsTitle: (name: string) => `${name} brings`,
  approveWhat: (name: string) => `add ${name}`,
  addedLabel: 'Added',
  badWord: 'A word is lowercase letters, digits and hyphens, and not one Windows keeps for itself.',
  back: 'Back',
  organisation: 'Organisation',
  googleOwn: (name: string) => `${name}’s own Google app`,
  googleFor: (domains: string) => `for ${domains}`,
  slackAppsSay: (apps: readonly ('read' | 'send')[], team: string) =>
    `${apps.length === 2 ? 'Two, to read and to post' : apps[0] === 'send' ? 'One to post' : apps.length === 1 ? 'One to read' : 'None'}, in the ${team} team`,
  slackAgent: 'and its agent app',
  linear: 'Linear',
  linearSuggests: (labels: string) => `Suggests ${labels}`,
  updates: 'Updates',
  updatesMax: { 'every-14-days': 'Checked at most every 14 days', never: 'Only by hand' },
  updatesNoBackground: 'None in the background',
  theFile: 'The file',
  fingerprint: (print: string) => `Fingerprint ${print}`,
  /** The help's: where the file's secrets go. */
  secretsSay: 'Any secret in the file goes straight to this Mac’s secret store, and is never shown here.',
  addThis: 'Add this workspace',
  notAdded: (message: string) => `Nothing was added: ${message}`,
  noFields: 'Agent Comms didn’t say which profile this is.',
  added: (name: string) => `${name} is added`,
  otherWord: (found: string, wanted: string) =>
    `This profile is for ${found}, not ${wanted}. A profile belongs to the workspace of its own word.`,
  asNew: (found: string) => `Add it as a new workspace, ${found}`,
  fromProfile: 'From the profile',
  done: (count: number, all: number) => `${count} of ${all} done`,
  googleSignIn: 'Google sign-in',
  slackApps: 'Slack apps',
  addedChip: 'Added',
  addedSay: 'Added from the profile.',
  connected: 'Connected',
  toDo: 'To do',
  signedIn: 'Signed in.',
  signInGoogle: 'Sign in with Google…',
  signInSlack: 'Sign in to Slack…',
  gmailSay: 'Sign in so agents can read and draft mail.',
  slackSay: (name: string) => `Sign in so agents can read the ${name} Slack.`,
  suggested: 'Suggested',
  suggestedName: (urlKey: string) => `Linear workspace ${urlKey}`,
  suggestedSay: 'The profile suggests it. It connects nothing here.',
  later: 'Finish later',
  open: (name: string) => `Open ${name}’s settings`,
  left: 'Connect what’s left',
} as const;

export const ADD_WORKSPACE_HELP: PageHelpContent = {
  title: ADD_WORKSPACE_COPY.title,
  what: [
    'A profile is a small file your organisation gives you. It names the Google sign-in and Slack apps to use, so you don’t have to make your own. It holds no mail, messages or passwords of yours.',
    ADD_WORKSPACE_COPY.secretsSay,
  ],
  steps: [
    'Pick the file, or press Drag it in and drop it on the small area that opens, from anywhere on this Mac.',
    'Check what it brings. Compare the fingerprint with the one your organisation gave you.',
    'Connect what is left. The profile’s accounts belong to the new workspace, whose Set up keeps this list until it is done.',
    'Hover a line’s state for what it means.',
  ],
};

type Waiting = Extract<ChangeOutcome, { state: 'needsTerminal' }> & { read: PendingProfileV1 };

/** A workspace's word from what it is called: lowercase letters, digits and hyphens, past every word taken already. */
export function wordFrom(name: string, taken: ReadonlySet<string>): string {
  const plain = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 32)
    .replace(/-+$/u, '');
  if (plain === '') return '';
  if (!taken.has(plain) && isTenantWord(plain)) return plain;
  for (let count = 2; count < 100; count += 1) {
    const next = `${plain.slice(0, 32 - String(count).length - 1).replace(/-+$/u, '')}-${count}`;
    if (!taken.has(next) && isTenantWord(next)) return next;
  }
  return plain;
}

type How = 'file' | 'empty';

/**
 * Add workspace, as a journey (screens rework design 2026-11-16, J1; board `workspaces.html` Add): how to start, then
 * for an empty one only what it is called, its word made from that (More shows it); from a file, the file, what it
 * brings with the approval core asks for, and what is left to connect. `forWord` is a hand-made workspace's own Add a
 * profile…: it starts from a file, for that word. `start` is how to start when it was chosen before the journey opened
 * (First run's own step 2).
 */
export function AddWorkspaceJourney({
  forWord,
  start,
  onClose,
}: {
  forWord?: string | undefined;
  start?: How | undefined;
  onClose: () => void;
}) {
  const bridge = useBridge();
  const change = useChange();
  const here = useApprovesHere();
  const { installation } = useAppData();
  const home = installation.state === 'ready' ? (installation.value.home ?? null) : null;
  const { reload, choose, tenants } = useTenantView();
  const [how, setHow] = useState<How | null>(forWord === undefined ? (start ?? null) : 'file');
  const [draft, setDraft] = useState<How | null>(null);
  const [wanted, setWanted] = useState(forWord);
  const [path, setPath] = useState<string | null>(null);
  const [problem, setProblem] = useState<{ message: string; hint: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState<Waiting | null>(null);
  const [otherWord, setOtherWord] = useState<{ found: string; wanted: string } | null>(null);
  const [added, setAdded] = useState<string | null>(null);
  // An empty one: what it is called, and its word, made from the name until the person types one of their own.
  const [label, setLabel] = useState('');
  const [typedWord, setTypedWord] = useState<string | null>(null);
  const [issues, setIssues] = useState<{ message: string }[]>([]);
  const taken = new Set(tenants.map((tenant) => tenant.word));
  const word = typedWord ?? wordFrom(label, taken);

  // What lands on the small window comes back as a path, or as why it can't be taken. A file that lands during the check
  // starts again: the name and the fingerprint on that step are of the file it read, and leaving it revokes its approval.
  // Once a workspace is added the last step shows neither.
  useEffect(() => {
    if (added !== null) return;
    const stops = [
      bridge.on('profile-file-dropped', ({ path: dropped }) => {
        setWaiting(null);
        setOtherWord(null);
        setPath(dropped);
        setProblem(null);
      }),
      bridge.on('profile-file-refused', ({ reason }) => {
        setProblem({ message: reason, hint: null });
      }),
    ];
    return () => {
      for (const stop of stops) void stop.then((unlisten) => unlisten()).catch(() => undefined);
    };
  }, [bridge, added]);

  const pick = async () => {
    setProblem(null);
    try {
      const picked = await bridge.pickProfileFile();
      if (picked !== null) setPath(picked);
    } catch (error) {
      setProblem({ message: errorMessage(error), hint: null });
    }
  };
  const openDrop = async () => {
    setProblem(null);
    try {
      await bridge.openProfileDrop();
    } catch (error) {
      setProblem({ message: errorMessage(error), hint: null });
    }
  };

  const prepare = async (file: string, against: string | undefined) => {
    setBusy(true);
    setProblem(null);
    setOtherWord(null);
    try {
      const outcome = await change.run({ kind: 'orgAdd', file });
      if (outcome.state === 'failed') {
        setProblem({ message: outcome.message, hint: outcome.hint });
        return;
      }
      if (outcome.state === 'applied') {
        // Core asks first, always: said rather than taken for an add.
        setProblem({ message: ADD_WORKSPACE_COPY.notAdded('core did not ask for an approval'), hint: null });
        return;
      }
      const read = readPendingProfile(outcome.profile);
      // What a person compares, and what the refusal below turns on: with no answer, neither can stand.
      if (read === null) {
        await bridge.revokePreview(outcome.approvalId).catch(() => undefined);
        setProblem({ message: ADD_WORKSPACE_COPY.notAdded(ADD_WORKSPACE_COPY.noFields), hint: null });
        return;
      }
      // From a hand-made workspace's Add a profile…, a profile of another word is refused here (WS31).
      if (against !== undefined && read.organisation !== against) {
        await bridge.revokePreview(outcome.approvalId).catch(() => undefined);
        setOtherWord({ found: read.organisation, wanted: against });
        return;
      }
      setWaiting({ ...outcome, read });
    } finally {
      setBusy(false);
    }
  };

  const organisation = waiting === null ? null : waiting.read;
  // Approved in Terminal, where nothing attests the app: the last step follows when it shows, as the person comes back.
  const shown = useCall<unknown>(
    waiting !== null && organisation !== null && added === null
      ? { kind: 'orgShow', organisation: organisation.organisation }
      : null,
  );
  useReloadOnReturn(shown.reload);
  useEffect(() => {
    if (shown.result.state === 'ready' && readOrgView(shown.result.value) !== null && organisation !== null) {
      setAdded(organisation.organisation);
      void reload();
    }
  }, [shown.result, organisation, reload]);

  const make = async () => {
    setProblem(null);
    if (!isTenantWord(word)) {
      setIssues([{ message: ADD_WORKSPACE_COPY.badWord }]);
      if (typedWord === null) setTypedWord(word);
      return;
    }
    setBusy(true);
    try {
      const name = label.trim();
      const result = await bridge.cli({ kind: 'tenantAdd', word, ...(name === '' ? {} : { label: name }) });
      if (result.status === 'ok') {
        await reload();
        onClose();
      } else {
        setProblem({
          message: result.status === 'failed' ? result.message : ADD_WORKSPACE_COPY.notMade,
          hint: result.status === 'failed' ? result.hint : null,
        });
      }
    } catch (error) {
      setProblem({ message: errorMessage(error), hint: null });
    } finally {
      setBusy(false);
    }
  };

  const restart = () => {
    setHow(null);
    setDraft(null);
    setPath(null);
    setWaiting(null);
    setOtherWord(null);
    setProblem(null);
    setIssues([]);
  };
  const location = path === null ? null : fileAndFolder(path, home);
  const tenant = added === null ? undefined : tenants.find((each) => each.word === added);
  const at: 'how' | 'empty' | 'pick' | 'check' | 'connect' =
    how === null ? 'how' : how === 'empty' ? 'empty' : added !== null ? 'connect' : waiting !== null ? 'check' : 'pick';
  const of = how === 'empty' || (how === null && draft === 'empty') ? 2 : 4;
  const step = { how: 1, empty: 2, pick: 2, check: 3, connect: 4 }[at];
  const done: JourneyDone[] = [
    ...(how === null
      ? []
      : [
          {
            id: 'how',
            label: ADD_WORKSPACE_COPY.how,
            value: how === 'file' ? ADD_WORKSPACE_COPY.fromFileDone : ADD_WORKSPACE_COPY.emptyChoice,
            ...(added === null ? { onChange: restart } : {}),
          },
        ]),
    ...(location === null || (at !== 'check' && at !== 'connect')
      ? []
      : [
          {
            id: 'file',
            label: ADD_WORKSPACE_COPY.theFile,
            value: <UntrustedText text={location.file} />,
            ...(added === null
              ? {
                  onChange: () => {
                    setWaiting(null);
                    setPath(null);
                  },
                }
              : {}),
          },
        ]),
    ...(added === null
      ? []
      : [
          {
            id: 'added',
            label: ADD_WORKSPACE_COPY.addedLabel,
            value: <UntrustedText text={ADD_WORKSPACE_COPY.added(tenant?.label ?? added)} />,
          },
        ]),
  ];

  let question: ReactNode = null;
  let actions: ReactNode = null;
  if (at === 'how') {
    question = (
      <JourneyQuestion title={ADD_WORKSPACE_COPY.howTitle}>
        <JourneyChoices
          label={ADD_WORKSPACE_COPY.howTitle}
          value={draft}
          onPick={(value) => setDraft(value as How)}
          choices={[
            { value: 'file', label: ADD_WORKSPACE_COPY.fromFile, sub: ADD_WORKSPACE_COPY.fromFileSub },
            { value: 'empty', label: ADD_WORKSPACE_COPY.emptyChoice, sub: ADD_WORKSPACE_COPY.emptySub },
          ]}
        />
      </JourneyQuestion>
    );
    actions = (
      <>
        <Button variant="secondary" onClick={onClose}>
          {ADD_WORKSPACE_COPY.cancel}
        </Button>
        <Button variant="primary" disabled={draft === null} onClick={() => setHow(draft)}>
          {ADD_WORKSPACE_COPY.next}
        </Button>
      </>
    );
  } else if (at === 'empty') {
    question = (
      <form
        noValidate
        id="add-workspace-empty"
        onSubmit={(event) => {
          event.preventDefault();
          void make();
        }}
      >
        <JourneyQuestion title={ADD_WORKSPACE_COPY.emptyName}>
          <Field name="label">
            <FieldLabel className="sr-only">{ADD_WORKSPACE_COPY.emptyName}</FieldLabel>
            <Input value={label} placeholder="Example Labs" onChange={(event) => setLabel(event.target.value)} />
          </Field>
          <details open={typedWord !== null || issues.length > 0} data-slot="add-workspace-more">
            <summary className="cursor-pointer text-(length:--cue-text-ui) text-fg-muted">
              {ADD_WORKSPACE_COPY.more}
            </summary>
            <div className="pt-(--cue-space-2)">
              <Field name="word" invalid={issues.length > 0}>
                <FieldLabel>{ADD_WORKSPACE_COPY.emptyWord}</FieldLabel>
                <Input
                  value={word}
                  placeholder="example-labs"
                  onChange={(event) => {
                    setTypedWord(event.target.value);
                    setIssues([]);
                  }}
                />
                <FieldError issues={issues} />
              </Field>
            </div>
          </details>
        </JourneyQuestion>
      </form>
    );
    actions = (
      <>
        <Button variant="secondary" onClick={restart}>
          {ADD_WORKSPACE_COPY.back}
        </Button>
        <Button type="submit" form="add-workspace-empty" variant="primary" loading={busy} disabled={word === ''}>
          {ADD_WORKSPACE_COPY.emptyMake}
        </Button>
      </>
    );
  } else if (at === 'pick') {
    question = (
      <JourneyQuestion title={ADD_WORKSPACE_COPY.steps.pick}>
        <div
          data-slot="profile-pick"
          className="flex flex-col items-center gap-(--cue-space-3) rounded-surface border border-border border-dashed px-(--cue-space-4) py-(--cue-space-5)"
        >
          {location === null ? (
            <span className="flex flex-wrap justify-center gap-(--cue-space-2)">
              <Button size="sm" onClick={() => void pick()}>
                {ADD_WORKSPACE_COPY.choose}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => void openDrop()}>
                {ADD_WORKSPACE_COPY.drop}
              </Button>
            </span>
          ) : (
            <span className="flex w-full min-w-0 items-center gap-(--cue-space-3)">
              <TenantTile>P</TenantTile>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-medium text-fg">
                  <UntrustedText text={location.file} />
                </span>
                <span className="truncate text-(length:--cue-text-ui) text-fg-muted">
                  <UntrustedText text={location.folder} />
                </span>
              </span>
              <Button size="sm" variant="ghost" onClick={() => setPath(null)}>
                {ADD_WORKSPACE_COPY.remove}
              </Button>
            </span>
          )}
        </div>
        {otherWord === null ? null : (
          <div className="flex flex-col items-start gap-(--cue-space-2)">
            <p role="alert" className="m-0 text-danger">
              <UntrustedText text={ADD_WORKSPACE_COPY.otherWord(otherWord.found, otherWord.wanted)} />
            </p>
            <Button
              size="sm"
              onClick={() => {
                setWanted(undefined);
                if (path !== null) void prepare(path, undefined);
              }}
            >
              {ADD_WORKSPACE_COPY.asNew(otherWord.found)}
            </Button>
          </div>
        )}
      </JourneyQuestion>
    );
    actions = (
      <>
        <Button variant="secondary" onClick={forWord === undefined ? restart : onClose}>
          {forWord === undefined ? ADD_WORKSPACE_COPY.back : ADD_WORKSPACE_COPY.cancel}
        </Button>
        <Button
          variant="primary"
          disabled={path === null}
          loading={busy}
          onClick={() => {
            if (path !== null) void prepare(path, wanted);
          }}
        >
          {ADD_WORKSPACE_COPY.next}
        </Button>
      </>
    );
  } else if (at === 'check' && waiting !== null && organisation !== null) {
    question = (
      <div className="flex flex-col gap-(--cue-space-4)">
        <section aria-label={ADD_WORKSPACE_COPY.brings} className="flex flex-col gap-(--cue-space-2)">
          <h3 className="m-0 font-semibold text-(length:--cue-text-emphasis) text-fg">
            <UntrustedText text={ADD_WORKSPACE_COPY.bringsTitle(organisation.label)} />
          </h3>
          {organisation.brings === null ? (
            <Fact term={ADD_WORKSPACE_COPY.organisation}>
              <UntrustedText text={organisation.label} />
            </Fact>
          ) : (
            <Brings label={organisation.label} brings={organisation.brings} />
          )}
          <Fact term={ADD_WORKSPACE_COPY.theFile}>
            <span className="flex flex-col gap-(--cue-space-1)">
              {location === null ? null : <UntrustedText text={location.file} />}
              <span className="font-mono text-fg-muted" data-slot="fingerprint">
                {ADD_WORKSPACE_COPY.fingerprint(fingerprintOf(organisation.sha256))}
              </span>
            </span>
          </Fact>
        </section>
        <ChangeApproveCard
          key={waiting.approvalId}
          change={waiting}
          what={ADD_WORKSPACE_COPY.approveWhat(organisation.label)}
          approveLabel={ADD_WORKSPACE_COPY.addThis}
          onDone={(result: TerminalOutcome | 'cancelled') => {
            if (result === 'cancelled') setWaiting(null);
          }}
          inApp={
            here && path !== null
              ? {
                  title: ADD_WORKSPACE_COPY.addThis,
                  approve: ADD_WORKSPACE_COPY.addThis,
                  call: { kind: 'orgAdd', file: path, appApproval: waiting.approvalId },
                  failed: ADD_WORKSPACE_COPY.notAdded,
                  onApproved: () => {
                    setAdded(organisation.organisation);
                    void reload();
                  },
                  onVoid: () => {
                    setWaiting(null);
                    if (path !== null) void prepare(path, wanted);
                  },
                }
              : undefined
          }
        />
      </div>
    );
  } else if (at === 'connect' && added !== null) {
    question = <ConnectStep word={added} tenant={tenant} />;
    actions = (
      <>
        <Button variant="secondary" onClick={onClose}>
          {ADD_WORKSPACE_COPY.later}
        </Button>
        <Button
          variant="primary"
          onClick={() => {
            onClose();
            choose({ kind: 'one', word: added });
          }}
        >
          <UntrustedText text={ADD_WORKSPACE_COPY.open(tenant?.label ?? added)} />
        </Button>
      </>
    );
  }

  return (
    <JourneyShell
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={ADD_WORKSPACE_COPY.title}
      step={step}
      of={of}
      done={done}
      actions={actions}
    >
      <div className="flex flex-col gap-(--cue-space-4)">
        {question}
        {problem === null ? null : (
          <div className="flex flex-col gap-(--cue-space-1)">
            <p role="alert" className="m-0 text-danger">
              <UntrustedText text={problem.message} />
            </p>
            {problem.hint === null ? null : (
              <p className="m-0 text-fg-muted">
                <UntrustedText text={problem.hint} />
              </p>
            )}
          </div>
        )}
      </div>
    </JourneyShell>
  );
}

/**
 * What the profile brings, before it is added (board `workspaces.html`, Add workspace's "what it brings"): a row for each
 * thing it sets — Google sign-in, Slack apps, Linear, Updates — as plain facts. Every name in them is the file's own text,
 * drawn as text from outside (`UntrustedText`). Core says it with no secret and no id in it.
 */
function Brings({ label, brings }: { label: string; brings: ProfileBringsV1 }) {
  const { google, slack, linear, updates } = brings;
  const own = (
    <UntrustedText
      text={
        google === null || google.serves === 'any'
          ? ADD_WORKSPACE_COPY.googleOwn(label)
          : `${ADD_WORKSPACE_COPY.googleOwn(label)}, ${ADD_WORKSPACE_COPY.googleFor(google.serves.join(', '))}`
      }
    />
  );
  const updatesWords = [
    ...(updates?.max == null ? [] : [ADD_WORKSPACE_COPY.updatesMax[updates.max]]),
    ...(updates?.background === false
      ? [
          updates.max == null
            ? ADD_WORKSPACE_COPY.updatesNoBackground
            : ADD_WORKSPACE_COPY.updatesNoBackground.toLowerCase(),
        ]
      : []),
  ].join(', ');
  return (
    <div data-slot="profile-brings" className="flex flex-col gap-(--cue-space-2)">
      {google === null ? null : <Fact term={ADD_WORKSPACE_COPY.googleSignIn}>{own}</Fact>}
      {slack === null ? null : (
        <Fact term={ADD_WORKSPACE_COPY.slackApps}>
          <UntrustedText
            text={`${ADD_WORKSPACE_COPY.slackAppsSay(slack.apps, slack.team)}${slack.agent ? `, ${ADD_WORKSPACE_COPY.slackAgent}` : ''}`}
          />
        </Fact>
      )}
      {linear.length === 0 ? null : (
        <Fact term={ADD_WORKSPACE_COPY.linear}>
          <UntrustedText text={ADD_WORKSPACE_COPY.linearSuggests(linear.map((each) => each.label).join(', '))} />
        </Fact>
      )}
      {updatesWords === '' ? null : <Fact term={ADD_WORKSPACE_COPY.updates}>{updatesWords}</Fact>}
    </div>
  );
}

function Fact({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-(--cue-space-3)">
      <span className="text-fg-muted">{term}</span>
      <span className="min-w-0 text-fg">{children}</span>
    </div>
  );
}

/** The last step: the profile as `org show` has it now, and what is left of it to connect. */
function ConnectStep({ word, tenant }: { word: string; tenant: TenantViewV1 | undefined }) {
  const { result, reload } = useCall<unknown>({ kind: 'orgShow', organisation: word });
  useReloadOnReturn(reload);
  const org = result.state === 'ready' ? readOrgView(result.value) : null;
  if (org === null) return null;
  return (
    <ConnectList
      org={org}
      tenant={tenant ?? { word, label: org.label, implied: false, hasProfile: true, accounts: [], jobs: {} }}
    />
  );
}

/** One line of what a profile brought: what it is, how it stands, and the sign-in still to do. */
export interface ListItem {
  key: string;
  name: string;
  chip: { words: string; tone: RowTone };
  say: string;
  /** A sign-in still to do: its product, and what its button says. */
  signIn?: { product: 'gmail' | 'slack'; word: string } | undefined;
  /** Counts toward done: a suggestion connects nothing, and is no step. */
  step: boolean;
}

/** What a profile brought, each line read from what is there now. */
export function connectItems(org: OrgViewV1, tenant: TenantViewV1): ListItem[] {
  const copy = ADD_WORKSPACE_COPY;
  const on = (platform: string) => tenant.accounts.some((account) => account.platform === platform);
  const added = { words: copy.addedChip, tone: 'ok' as const };
  const items: ListItem[] = [];
  if (org.gmail !== null) {
    items.push({ key: 'google', name: copy.googleSignIn, chip: added, say: copy.addedSay, step: true });
    items.push(
      on('gmail')
        ? {
            key: 'gmail',
            name: `${tenant.word}/gmail`,
            chip: { words: copy.connected, tone: 'ok' },
            say: copy.signedIn,
            step: true,
          }
        : {
            key: 'gmail',
            name: `${tenant.word}/gmail`,
            chip: { words: copy.toDo, tone: 'warn' },
            say: copy.gmailSay,
            signIn: { product: 'gmail', word: copy.signInGoogle },
            step: true,
          },
    );
  }
  if (org.slack !== null) {
    items.push({ key: 'apps', name: copy.slackApps, chip: added, say: copy.addedSay, step: true });
    items.push(
      on('slack')
        ? {
            key: 'slack',
            name: `${tenant.word}/slack`,
            chip: { words: copy.connected, tone: 'ok' },
            say: copy.signedIn,
            step: true,
          }
        : {
            key: 'slack',
            name: `${tenant.word}/slack`,
            chip: { words: copy.toDo, tone: 'warn' },
            say: copy.slackSay(org.slack.workspaceName || tenant.label),
            signIn: { product: 'slack', word: copy.signInSlack },
            step: true,
          },
    );
  }
  for (const suggestion of org.suggests) {
    items.push({
      key: `linear-${suggestion.urlKey}`,
      name: copy.suggestedName(suggestion.urlKey),
      chip: { words: copy.suggested, tone: 'neutral' },
      say: copy.suggestedSay,
      step: false,
    });
  }
  return items;
}

/**
 * What a profile brought, and what is left of it (§11's "Step 3 is a checklist kept on the workspace"). It is read from
 * what is there now, an account counting once it is connected, so it is kept with no list of its own to go stale.
 */
export function ConnectList({
  org,
  tenant,
  hideWhenDone = false,
}: {
  org: OrgViewV1;
  tenant: TenantViewV1;
  hideWhenDone?: boolean;
}) {
  // Each sign-in runs from the app on a Mac (DA17), at a terminal elsewhere; the list reads it again on the focus.
  const sign = useSignInHere();
  const [signing, setSigning] = useState<{ account: string; channel: 'gmail' | 'slack' } | null>(null);
  const items = connectItems(org, tenant);
  const steps = items.filter((item) => item.step);
  const done = steps.filter((item) => item.signIn === undefined).length;
  if (hideWhenDone && done === steps.length) return null;
  const signIn = async (product: 'gmail' | 'slack', account: string) => {
    setSigning({ account, channel: product });
    await sign.start({ channel: product, account, again: false });
  };
  return (
    <TenantGroup
      title={ADD_WORKSPACE_COPY.left}
      mark={
        <Chip tone={done === steps.length ? 'ok' : 'warn'} variant="tinted">
          {ADD_WORKSPACE_COPY.done(done, steps.length)}
        </Chip>
      }
    >
      <Panel>
        <ul aria-label={ADD_WORKSPACE_COPY.left} className="flex flex-col">
          {items.map((item) => (
            <li key={item.key} data-connect={item.key}>
              <TenantRow
                tile={<TenantTile>{item.signIn === undefined ? '✓' : ''}</TenantTile>}
                name={item.name}
                chip={item.chip}
                say={item.say}
                actions={
                  item.signIn === undefined ? null : (
                    <Button
                      size="sm"
                      disabled={signingIn(sign.here)}
                      onClick={() => void signIn((item.signIn as { product: 'gmail' | 'slack' }).product, item.name)}
                    >
                      {item.signIn.word}
                    </Button>
                  )
                }
              />
            </li>
          ))}
        </ul>
      </Panel>
      {signing === null || sign.here.at === 'idle' || sign.here.at === 'signed-in' ? null : (
        <SignInHereView sign={sign} account={signing.account} channel={signing.channel} />
      )}
    </TenantGroup>
  );
}
