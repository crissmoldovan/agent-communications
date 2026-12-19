/**
 * One account's agents' parts (0.34.0, spec 2026-10-26-desktop-0340 §B2; sub-navigation design 2026-11-11, board
 * `Account`): what agents may do there, a switch per act; the conversations (Slack) or the people and domains (mail) that
 * allow less or more; how their messages look there (Slack); and the replies approved in advance there (Slack). The
 * account's page shows each as a part of its own, one at a time. What agents may do and how messages look change the
 * page's one draft (`components/DraftKit.tsx`, the owner's decision of 2026-11-18), applied with its Review and approve.
 * A line for a conversation or a person, and ending a reply approved in advance, still go through the change flow
 * (`change-flow.tsx`): what only takes away applies at once, what lets an agent do more is approved there. Making a
 * standing approval stays at the terminal, with its code: the part says so. What each act, each look and each change
 * means is the page's help (`accountHelp`), not a line under it (screen text design T1, T3).
 */
import {
  Avatar,
  Button,
  Checkbox,
  CheckboxGroup,
  Chip,
  Dialog,
  EmptyState,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  Input,
  Panel,
  Radio,
  RadioGroup,
  Row,
  Switch,
} from '@cueplusplus/ui';
import { type FormEvent, type ReactNode, useState } from 'react';
import { useBridge } from '../../bridge-context.tsx';
import type {
  BehaviourAct,
  BehaviourReport,
  LabelReport,
  StandingReport,
  StandingView,
  WorkspaceView,
} from '../../cli-types.ts';
import { DraftMark, type DraftOp, onOff, useDraftPart } from '../../components/DraftKit.tsx';
import { Fact, Facts } from '../../components/Facts.tsx';
import { LoadingRows } from '../../components/Loading.tsx';
import { Gated } from '../../components/NeedsNewerCli.tsx';
import { ScreenState } from '../../components/ScreenState.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import type { Loadable } from '../../data.tsx';
import { isApprovalId, isMailConversation, isSlackConversation } from '../../grammar.ts';
import { keptReading } from '../../hooks/use-call.ts';
import type { Call } from '../../ipc.ts';
import { partsOf, phraseOf } from '../../label-look.ts';
import { accountsRead } from '../../screen-reads.ts';
import type { Read } from '../Agent.tsx';
import { TenantGroup } from '../tenant/TenantRow.tsx';
import {
  ACTS,
  type ActingChannel,
  actsArgument,
  actsInWords,
  allowedActs,
  approvedFor,
  hasAccountRule,
  mayInWords,
  overrideText,
} from './acts.ts';
import { type Flow, useFlow } from './change-flow.tsx';

/** The page's words that are not a sentence about one change. */
export const AGENTS_HERE_COPY = {
  may: 'What agents may do',
  /** The help's, with what each act means under its own heading. */
  mayNote: 'Each send still waits for your yes.',
  actsHeading: 'What each act is',
  mayIntro: 'Turning one off applies at once. Turning one on asks you to approve it.',
  unreadable: 'A rule this release cannot read holds this account to nothing:',
  notActing: 'Agents do nothing from this account through Agent Comms.',
  conversations: 'In one conversation',
  conversationsIntro: 'A conversation can allow less than the rest of the account, or more.',
  noConversations: (account: string) => `None: every conversation allows what ${account} allows.`,
  addConversation: 'Add a conversation…',
  people: 'For some people',
  peopleIntro:
    'An address, or @ and a domain for everyone there, can allow less than the rest of the account, or more. An email goes only if everyone on it is allowed.',
  noPeople: (account: string) => `None: agents may write to anyone ${account} may.`,
  addPerson: 'Add people…',
  conversation: 'Conversation',
  conversationHint:
    'Its id, as Slack shows it at the bottom of the conversation’s details: C… for a channel, G… or D… for a group or direct message, or U… for your direct messages with that person.',
  conversationProblem: 'Give the conversation’s id as Slack shows it, such as C0123ABCD, not its name.',
  who: 'Address, or @ and a domain',
  whoProblem: 'Type an address, such as jo@client.test, or @ and a domain, such as @client.test, for everyone there.',
  agentsMay: 'Agents may',
  addSlackHint: 'Allowing less than the rest of the account applies at once. Allowing more asks you to approve it.',
  addMailHint:
    'Tick nothing to keep agents from writing to them at all. Allowing less than the rest of the account applies at once; allowing more asks you to approve it.',
  save: 'Save',
  cancel: 'Cancel',
  remove: 'Remove…',
  look: 'How their messages look',
  asApp: 'As the Agent Comms app',
  asAppHint: 'Slack shows an APP badge beside it, which nobody can fake.',
  asYou: 'As you, tagged',
  asYouHint: 'Your own name, with the tag at the start of the message.',
  sample: 'Thanks, I’ll look at this today.',
  sampleTime: '10:42',
  appBadge: 'APP',
  whereNoApp: 'Where the app can’t post, such as a direct message, it goes as you, tagged.',
  lookHow: 'Choosing the app applies at once. Choosing “as you, tagged” asks you to approve it.',
  exceptions: 'Reactions and replies that go as you, untagged, are under Agents.',
  lookUnknown: 'This workspace’s look could not be read.',
  advance: 'Replies you approved in advance',
  advanceIntro:
    'Your yes given ahead of time, for quick acknowledgements only: a reaction or a short fixed reply to a new message.',
  noAdvance: 'None. An agent can prepare one; you approve it at your terminal.',
  endOne: 'End',
  endAll: 'End all',
  endAllTitle: 'End every reply approved in advance?',
  endAllElsewhere: (count: number) =>
    `End all also ends the ${count} in other workspaces: it ends every reply approved in advance on this computer.`,
  keepThem: 'Keep them',
  endingApplies: 'Ending one applies at once.',
  picks:
    'The agent picks which new message to acknowledge, and with which of these. It never writes the words, and it can’t pick an old message or another channel.',
  answerWith: 'An agent may answer a new message with',
  howOften: 'How often',
  ends: 'Ends',
  active: 'Active',
  pending: 'Waiting for your terminal',
  fromLine: 'How the From line looks is set in Settings → Your agents, under How agents sign.',
} as const;

/** A read's loading and error states, in the part's place: rows in the shape of its own while it is read. */
function Pending<T>({ value, children }: { value: Loadable<T>; children: (value: T) => ReactNode }) {
  if (value.state === 'loading') return <LoadingRows rows={2} />;
  if (value.state !== 'ready') return <ScreenState value={value}>{() => null}</ScreenState>;
  return <>{children(value.value)}</>;
}

/** This account's line in the rules, or what keeps it from having one. */
function useAccountView(read: Read<BehaviourReport>, account: string) {
  return read.result.state === 'ready'
    ? read.result.value.accounts.find((each) => each.account === account)
    : undefined;
}

// ── What agents may do ─────────────────────────────────────────────────────────────────────────────────────────────

/** What agents may do: a switch per act. Gated on a core that has the rules. */
export function MayPart({
  channel,
  account,
  read,
}: {
  channel: ActingChannel;
  account: string;
  read: Read<BehaviourReport>;
}) {
  return (
    <Gated feature="behaviour">
      <MaySection channel={channel} account={account} read={read} />
    </Gated>
  );
}

/** What the draft holds for each act: on, or off, where it differs from what is saved. */
type MayDraft = Readonly<Partial<Record<BehaviourAct, boolean>>>;

/**
 * What the draft of What agents may do comes to (the owner's decision of 2026-11-18): what it turns off, at once, as one
 * `behaviour allow` of what stays; then what it turns on, as one change core prepares — `behaviour clear` where every act
 * is allowed again — approved with the page's set.
 */
export function mayOps(
  channel: ActingChannel,
  account: string,
  report: BehaviourReport,
  view: BehaviourReport['accounts'][number],
  drafted: MayDraft,
): DraftOp[] {
  const saved = allowedActs(channel, view.allowed);
  const offs = ACTS[channel].filter((each) => drafted[each.act] === false && saved.includes(each.act));
  const ons = ACTS[channel].filter((each) => drafted[each.act] === true && !saved.includes(each.act));
  const row = (each: (typeof ACTS)[ActingChannel][number], on: boolean) => ({
    id: `may:${each.act}`,
    group: 'may',
    groupTitle: AGENTS_HERE_COPY.may,
    title: each.label,
    now: onOff(!on),
    after: onOff(on),
    waits: on,
  });
  const kept = saved.filter((act) => !offs.some((each) => each.act === act));
  const ops: DraftOp[] = [];
  if (offs.length > 0) {
    ops.push({
      id: 'may-off',
      rows: offs.map((each) => row(each, false)),
      prepare: { kind: 'behaviourAllow', account, acts: actsArgument(kept) },
    });
  }
  if (ons.length > 0) {
    const next = [...kept, ...ons.map((each) => each.act)];
    const every = ACTS[channel].every((each) => next.includes(each.act));
    const call: Extract<Call, { kind: 'behaviourAllow' | 'behaviourClear' }> =
      every && (offs.length > 0 || hasAccountRule(report, account))
        ? { kind: 'behaviourClear', account }
        : { kind: 'behaviourAllow', account, acts: actsArgument(next) };
    ops.push({ id: 'may-on', rows: ons.map((each) => row(each, true)), prepare: call, answer: approvedFor(call) });
  }
  return ops;
}

function MaySection({
  channel,
  account,
  read,
}: {
  channel: ActingChannel;
  account: string;
  read: Read<BehaviourReport>;
}) {
  const [drafted, setDrafted] = useState<MayDraft>({});
  const report = read.result.state === 'ready' ? read.result.value : null;
  const line = report?.accounts.find((each) => each.account === account);
  useDraftPart('may', {
    order: 10,
    ops: report === null || line === undefined ? [] : mayOps(channel, account, report, line, drafted),
    discard: () => setDrafted({}),
    reload: read.reload,
  });
  return (
    <TenantGroup title={AGENTS_HERE_COPY.may}>
      <Pending value={read.result}>
        {(report) => {
          const view = report.accounts.find((each) => each.account === account);
          if (view === undefined)
            return (
              <Panel className="p-(--cue-space-4)">
                <p className="text-fg-muted">{AGENTS_HERE_COPY.notActing}</p>
              </Panel>
            );
          const holding = report.unreadable.filter((each) => each.account === null || each.account === account);
          const saved = allowedActs(channel, view.allowed);
          return (
            <>
              {holding.length === 0 ? null : (
                <div className="flex flex-col gap-(--cue-space-1) rounded-surface bg-(--cue-warn-soft) px-(--cue-space-4) py-(--cue-space-3)">
                  <p className="text-warn">{AGENTS_HERE_COPY.unreadable}</p>
                  <p className="text-fg">
                    <UntrustedText text={holding.map((each) => each.reason).join('\n')} />
                  </p>
                </div>
              )}
              <Panel>
                <ul aria-label={AGENTS_HERE_COPY.may} className="flex flex-col">
                  {ACTS[channel].map((each) => {
                    const on = drafted[each.act] ?? saved.includes(each.act);
                    return (
                      <li key={each.act} data-act={each.act}>
                        <Row className="items-center gap-(--cue-space-4)">
                          <span className="min-w-0 flex-1 font-medium text-fg">{each.label}</span>
                          {on === saved.includes(each.act) ? null : <DraftMark />}
                          <Switch
                            aria-label={each.label}
                            checked={on}
                            onCheckedChange={(next) =>
                              setDrafted((now) => {
                                const { [each.act]: _dropped, ...rest } = now;
                                return next === saved.includes(each.act) ? rest : { ...rest, [each.act]: next };
                              })
                            }
                          />
                        </Row>
                      </li>
                    );
                  })}
                </ul>
              </Panel>
            </>
          );
        }}
      </Pending>
    </TenantGroup>
  );
}

/**
 * The conversations (Slack), or the people and domains (mail), that allow less than the account, or more: a part of its
 * own, "In one conversation" or "For some people", with Add… at its heading. Resend has none.
 */
export function ExceptionsPart({
  channel,
  account,
  read,
}: {
  channel: Exclude<ActingChannel, 'resend'>;
  account: string;
  read: Read<BehaviourReport>;
}) {
  return (
    <Gated feature="behaviour">
      <Exceptions channel={channel} account={account} read={read} />
    </Gated>
  );
}

function Exceptions({
  channel,
  account,
  read,
}: {
  channel: Exclude<ActingChannel, 'resend'>;
  account: string;
  read: Read<BehaviourReport>;
}) {
  const flow = useFlow(read.reload);
  const [adding, setAdding] = useState(false);
  const slack = channel === 'slack';
  const title = slack ? AGENTS_HERE_COPY.conversations : AGENTS_HERE_COPY.people;
  const view = useAccountView(read, account);
  return (
    <TenantGroup
      title={title}
      action={
        view === undefined ? undefined : (
          <Button size="sm" variant="secondary" disabled={adding} onClick={() => setAdding(true)}>
            {slack ? AGENTS_HERE_COPY.addConversation : AGENTS_HERE_COPY.addPerson}
          </Button>
        )
      }
    >
      <Pending value={read.result}>
        {() =>
          view === undefined ? (
            <Panel className="p-(--cue-space-4)">
              <p className="text-fg-muted">{AGENTS_HERE_COPY.notActing}</p>
            </Panel>
          ) : (
            <Overrides
              channel={channel}
              account={account}
              view={view}
              flow={flow}
              adding={adding}
              onAdding={setAdding}
              title={title}
            />
          )
        }
      </Pending>
      {flow.view}
    </TenantGroup>
  );
}

function Overrides({
  channel,
  account,
  view,
  flow,
  adding,
  onAdding,
  title,
}: {
  channel: Exclude<ActingChannel, 'resend'>;
  account: string;
  view: BehaviourReport['accounts'][number];
  flow: Flow;
  adding: boolean;
  onAdding: (adding: boolean) => void;
  title: string;
}) {
  const slack = channel === 'slack';
  const accountActs = allowedActs(channel, view.allowed);
  const remove = (place: string) => {
    const call: Extract<Call, { kind: 'behaviourClear' }> = { kind: 'behaviourClear', account, conversation: place };
    const domain = place.startsWith('@');
    void flow.run(place, call, {
      applied: slack
        ? `Removed at once: ${place} now allows what the rest of ${account} allows.`
        : `Removed at once: ${place} is treated like everyone else.`,
      asking: {
        title: `Remove the line for ${place}? Approve it`,
        body: slack
          ? `${place} would then allow what the rest of ${account} allows: ${actsInWords(channel, accountActs)}.`
          : `Agents could then write to ${domain ? `anyone at ${place.slice(1)}` : place} as they may to anyone else: ${actsInWords(channel, accountActs)}.`,
        approved: slack
          ? `Approved. ${place} now allows what the rest of ${account} allows.`
          : `Approved. ${place} is treated like everyone else now.`,
        approve: approvedFor(call),
      },
    });
  };
  return (
    <>
      <Panel>
        {view.conversations.length === 0 ? (
          <p className="px-(--cue-pad-row-x) py-(--cue-space-3) text-fg-muted">
            {slack ? AGENTS_HERE_COPY.noConversations(account) : AGENTS_HERE_COPY.noPeople(account)}
          </p>
        ) : (
          <ul aria-label={title} className="flex flex-col">
            {view.conversations.map((each) => (
              <li key={each.conversation}>
                <Row className="items-center gap-(--cue-space-4)">
                  <span className="flex min-w-0 flex-1 flex-col gap-(--cue-space-1)">
                    <span className="min-w-0 font-medium font-mono text-fg">
                      <UntrustedText text={each.conversation} />
                    </span>
                    <span className="min-w-0 text-(length:--cue-text-label) text-fg-muted">
                      {overrideText(channel, each.conversation, each.allowed)}
                    </span>
                  </span>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`Remove the line for ${each.conversation}`}
                    loading={flow.busy === each.conversation}
                    disabled={flow.busy !== null && flow.busy !== each.conversation}
                    onClick={() => remove(each.conversation)}
                  >
                    {AGENTS_HERE_COPY.remove}
                  </Button>
                </Row>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      {adding ? (
        <AddOverride
          channel={channel}
          busy={flow.busy !== null}
          onCancel={() => onAdding(false)}
          onSave={(place, acts) => {
            onAdding(false);
            const call: Extract<Call, { kind: 'behaviourAllow' }> = {
              kind: 'behaviourAllow',
              account,
              acts: actsArgument(acts),
              conversation: place,
            };
            const extra = acts.filter((act) => !accountActs.includes(act));
            const scope = slack ? `in ${place}` : `for ${place}`;
            void flow.run(place, call, {
              applied: `Added at once, because it allows no more than the rest of ${account}: ${scope}, ${mayInWords(channel, acts)}.`,
              asking: {
                title: slack
                  ? `Let agents do more in ${place} than in the rest of ${account}? Approve it`
                  : `Let agents do more for ${place} than for everyone else? Approve it`,
                body:
                  extra.length > 0
                    ? `${slack ? place : `For ${place}`}${slack ? ' would allow' : ','} ${slack ? actsInWords(channel, acts) : mayInWords(channel, acts)}. That includes ${actsInWords(channel, extra)}, which the rest of ${account} doesn’t allow.`
                    : `${scope.charAt(0).toUpperCase()}${scope.slice(1)}, ${mayInWords(channel, acts)}: more than it allows now.`,
                approved: `Approved. ${scope.charAt(0).toUpperCase()}${scope.slice(1)}, ${mayInWords(channel, acts)}.`,
                approve: approvedFor(call),
              },
            });
          }}
        />
      ) : null}
    </>
  );
}

/** Adding a line: the conversation, or the address or domain, and what agents may do there. Checked before it is sent. */
function AddOverride({
  channel,
  busy,
  onCancel,
  onSave,
}: {
  channel: Exclude<ActingChannel, 'resend'>;
  busy: boolean;
  onCancel: () => void;
  onSave: (place: string, acts: BehaviourAct[]) => void;
}) {
  const slack = channel === 'slack';
  const [place, setPlace] = useState('');
  const [acts, setActs] = useState<string[]>([]);
  const [issues, setIssues] = useState<{ message: string }[]>([]);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const given = place.trim();
    const fits = slack ? isSlackConversation(given) : isMailConversation(given);
    if (!fits) {
      setIssues([{ message: slack ? AGENTS_HERE_COPY.conversationProblem : AGENTS_HERE_COPY.whoProblem }]);
      return;
    }
    onSave(
      given,
      ACTS[channel].map((each) => each.act).filter((act) => acts.includes(act)),
    );
  };
  const title = slack ? 'Add a conversation' : 'Add a person or domain';
  return (
    <form
      aria-label={title}
      noValidate
      onSubmit={submit}
      className="flex flex-col gap-(--cue-space-3) rounded-surface bg-surface-2 p-(--cue-space-4)"
    >
      <p className="font-medium text-fg">{title}</p>
      <Field name="conversation" invalid={issues.length > 0}>
        <FieldLabel>{slack ? AGENTS_HERE_COPY.conversation : AGENTS_HERE_COPY.who}</FieldLabel>
        <Input
          value={place}
          placeholder={slack ? 'C0123ABCD' : 'jo@client.test or @client.test'}
          onChange={(event) => {
            setPlace(event.target.value);
            setIssues([]);
          }}
        />
        {slack ? <FieldDescription>{AGENTS_HERE_COPY.conversationHint}</FieldDescription> : null}
        <FieldError issues={issues} />
      </Field>
      <Field name="acts">
        <FieldLabel>{AGENTS_HERE_COPY.agentsMay}</FieldLabel>
        <CheckboxGroup
          aria-label={AGENTS_HERE_COPY.agentsMay}
          className="flex-row flex-wrap gap-x-(--cue-space-5)"
          value={acts}
          onValueChange={(value) => setActs([...value])}
        >
          {ACTS[channel].map((each) => (
            <Checkbox key={each.act} value={each.act} label={each.label} />
          ))}
        </CheckboxGroup>
      </Field>
      <div className="flex gap-(--cue-space-2)">
        <Button type="submit" variant="primary" disabled={busy}>
          {AGENTS_HERE_COPY.save}
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          {AGENTS_HERE_COPY.cancel}
        </Button>
      </div>
    </form>
  );
}

// ── How their messages look here (Slack) ───────────────────────────────────────────────────────────────────────────

/** A person's initials, for the tagged preview's picture. */
function initials(name: string): string {
  const letters = name
    .split(/\s+/u)
    .filter((part) => part !== '')
    .map((part) => [...part][0] ?? '')
    .join('');
  return [...letters].slice(0, 2).join('').toUpperCase();
}

/** The look a draft chose: as the app, at once; as the person, tagged, a change core prepares and the page's set approves. */
function lookOp(account: string, saved: 'app' | 'labelled', style: 'app' | 'labelled'): DraftOp {
  const said = (value: 'app' | 'labelled') => (value === 'app' ? AGENTS_HERE_COPY.asApp : AGENTS_HERE_COPY.asYou);
  return {
    id: 'look',
    rows: [
      {
        id: 'look',
        group: 'look',
        groupTitle: AGENTS_HERE_COPY.look,
        title: AGENTS_HERE_COPY.look,
        now: said(saved),
        after: said(style),
        waits: style === 'labelled',
      },
    ],
    prepare: { kind: 'labelStyle', account, style },
    answer:
      style === 'labelled'
        ? (approvalId) => ({ kind: 'labelStyleApproved', account, style: 'labelled', approvalId })
        : undefined,
  };
}

/**
 * How their messages look here (Slack): as the app, or as the person, tagged. Whether what goes as the person carries
 * the name is the Name row of the account's tag, on its Agents part (L9): the tagged preview follows it. Both previews
 * carry the label's icon (L7).
 */
export function LookPart({ account, read }: { account: string; read: Read<LabelReport> }) {
  const [drafted, setDrafted] = useState<'app' | 'labelled' | null>(null);
  // The workspace's name and the person's name in it, as the Accounts list read them: kept, not read again.
  const kept = keptReading<WorkspaceView[]>(useBridge(), accountsRead('slack'))?.result;
  const workspace =
    kept?.state === 'ready' && Array.isArray(kept.value)
      ? kept.value.find((each) => each.alias === account)
      : undefined;
  const saved =
    read.result.state === 'ready'
      ? read.result.value.accounts.find((each) => each.account === account)?.style
      : undefined;
  useDraftPart('look', {
    order: 40,
    ops: saved === undefined || drafted === null || drafted === saved ? [] : [lookOp(account, saved, drafted)],
    discard: () => setDrafted(null),
    reload: read.reload,
  });
  return (
    <TenantGroup title={AGENTS_HERE_COPY.look}>
      <Pending value={read.result}>
        {(report) => {
          const view = report.accounts.find((each) => each.account === account);
          if (view?.style === undefined)
            return (
              <Panel className="p-(--cue-space-4)">
                <p className="text-fg-muted">{AGENTS_HERE_COPY.lookUnknown}</p>
              </Panel>
            );
          const parts = partsOf(report);
          const name = workspace?.you ?? report.name ?? 'You';
          // The account's Name row (L9), as core reports it for what goes as the person.
          const repeat = view.repeatName !== false;
          const appPhrase = phraseOf(name, parts.word, parts.icon);
          const youPhrase = phraseOf(repeat ? name : null, parts.word, parts.icon);
          const style = drafted ?? view.style;
          const choose = (value: string) => {
            if (value !== 'app' && value !== 'labelled') return;
            setDrafted(value === view.style ? null : value);
          };
          return (
            <>
              {style === view.style ? null : <DraftMark />}
              <RadioGroup
                aria-label={AGENTS_HERE_COPY.look}
                className="grid gap-(--cue-space-3) sm:grid-cols-2"
                value={style}
                onValueChange={(value) => choose(String(value))}
              >
                <Radio
                  value="app"
                  label={
                    <LookChoice title={AGENTS_HERE_COPY.asApp}>
                      <Avatar fallback="A" />
                      <span className="flex min-w-0 flex-col gap-(--cue-space-1)">
                        <span className="flex flex-wrap items-center gap-(--cue-space-2)">
                          <span data-slot="look-app-name" className="font-semibold text-fg">
                            <UntrustedText text={appPhrase} />
                          </span>
                          <Chip variant="tag">{AGENTS_HERE_COPY.appBadge}</Chip>
                          <span className="text-(length:--cue-text-label) text-fg-subtle">
                            {AGENTS_HERE_COPY.sampleTime}
                          </span>
                        </span>
                        <span className="text-fg">{AGENTS_HERE_COPY.sample}</span>
                      </span>
                    </LookChoice>
                  }
                />
                <Radio
                  value="labelled"
                  label={
                    <LookChoice title={AGENTS_HERE_COPY.asYou}>
                      <Avatar fallback={initials(name)} />
                      <span className="flex min-w-0 flex-col gap-(--cue-space-1)">
                        <span className="flex flex-wrap items-center gap-(--cue-space-2)">
                          <span className="font-semibold text-fg">
                            <UntrustedText text={name} />
                          </span>
                          <span className="text-(length:--cue-text-label) text-fg-subtle">
                            {AGENTS_HERE_COPY.sampleTime}
                          </span>
                        </span>
                        <span className="text-fg">
                          <span data-slot="look-you-tag" className="font-semibold">
                            <UntrustedText text={`${youPhrase}:`} />
                          </span>{' '}
                          {AGENTS_HERE_COPY.sample}
                        </span>
                      </span>
                    </LookChoice>
                  }
                />
              </RadioGroup>
              {view.appRoute === false && view.note !== undefined ? (
                <p className="text-warn">
                  <UntrustedText text={view.note} />
                </p>
              ) : null}
            </>
          );
        }}
      </Pending>
    </TenantGroup>
  );
}

/** One way messages may look: its name, and a message drawn that way. What it means is the page's help. */
function LookChoice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <span className="flex min-w-0 flex-col gap-(--cue-space-2)">
      <span className="font-medium text-fg">{title}</span>
      <span
        aria-hidden="true"
        className="flex items-start gap-(--cue-space-3) rounded-surface bg-surface-2 p-(--cue-space-3)"
      >
        {children}
      </span>
    </span>
  );
}

// ── Replies approved in advance (Slack) ────────────────────────────────────────────────────────────────────────────

/** Where a standing approval holds, in words: "In #general", or "In threads you're in". */
function placesText(approval: StandingView): string {
  if (approval.places.kind === 'threads-i-am-in') return 'In threads you’re in';
  const names = approval.places.places.map((place) => (place.name === null ? place.id : `#${place.name}`));
  return `In ${names.join(', ')}`;
}

/** When an active one ends, from now: "In 5 days", "Within a day". */
function endsIn(iso: string, now: number): string {
  const at = new Date(iso).getTime();
  if (Number.isNaN(at)) return iso;
  const days = Math.ceil((at - now) / 86_400_000);
  if (days <= 1) return 'Within a day';
  return `In ${days} days`;
}

function when(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? iso
    : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/** What an ended-every-one answer could not do, said beside it (core's `partial`). */
function partialOf(data: unknown): string[] {
  const partial = (data as { partial?: unknown } | null)?.partial;
  return Array.isArray(partial) ? partial.filter((note): note is string => typeof note === 'string') : [];
}

const live = (approval: StandingView) => approval.state !== 'ended';

/** The replies approved in advance that still hold in `account`: the rail counts them. */
export function advanceHere(result: Loadable<StandingReport>, account: string): readonly StandingView[] {
  const all = result.state === 'ready' ? result.value.approvals : [];
  return all.filter((approval) => approval.workspace === account && live(approval));
}

/**
 * Replies approved in advance here (Slack), from the standing approvals the page reads once (`standingList`), so its rail
 * can count them. Gated on a core that has them.
 */
export function AdvancePart({ account, read }: { account: string; read: Read<StandingReport> }) {
  return (
    <Gated feature="standing">
      <AdvanceSection account={account} read={read} />
    </Gated>
  );
}

function AdvanceSection({ account, read }: { account: string; read: Read<StandingReport> }) {
  const flow = useFlow(read.reload);
  const all = read.result.state === 'ready' ? read.result.value.approvals : [];
  const here = advanceHere(read.result, account);
  const elsewhere = all.filter((approval) => approval.workspace !== account && live(approval)).length;
  // Ending them all is offered whenever there may be one to end here: while the list could not be read, too.
  const offerOff = read.result.state === 'error' || here.length > 0;
  // Where End all reaches past this account, it asks first, and says how far (screen text design T6).
  const [confirming, setConfirming] = useState(false);
  const endAll = () =>
    void flow.run(
      'off',
      { kind: 'standingOff' },
      {
        applied: (data) =>
          [
            elsewhere > 0
              ? 'Ended at once: no replies are approved in advance on this computer now, in any workspace.'
              : `Ended at once: no replies are approved in advance in ${account} now.`,
            ...partialOf(data),
          ].join('\n'),
      },
    );
  const endOne = (approval: StandingView) => {
    if (!isApprovalId(approval.id)) {
      flow.refuse('This standing approval has an id that cannot be passed on safely.');
      return;
    }
    void flow.run(
      approval.id,
      { kind: 'standingRevoke', id: approval.id },
      {
        applied: `Ended at once. ${placesText(approval)}, agents ask you before each acknowledgement again.`,
      },
    );
  };
  return (
    <TenantGroup
      title={AGENTS_HERE_COPY.advance}
      action={
        <Button
          size="sm"
          variant="danger-outline"
          disabled={!offerOff || (flow.busy !== null && flow.busy !== 'off')}
          loading={flow.busy === 'off'}
          onClick={() => (elsewhere > 0 ? setConfirming(true) : endAll())}
        >
          {AGENTS_HERE_COPY.endAll}
        </Button>
      }
    >
      <Pending value={read.result}>
        {() =>
          here.length === 0 ? (
            <Panel>
              <EmptyState title={AGENTS_HERE_COPY.noAdvance} />
            </Panel>
          ) : (
            <Panel>
              <ul aria-label={AGENTS_HERE_COPY.advance} className="flex flex-col divide-y divide-border">
                {here.map((approval) => (
                  <li
                    key={approval.id}
                    className="flex flex-col gap-(--cue-space-3) px-(--cue-pad-row-x) py-(--cue-space-4)"
                  >
                    <div className="flex flex-wrap items-center gap-(--cue-space-3)">
                      <Chip tone={approval.state === 'active' ? 'ok' : 'info'}>
                        {approval.state === 'active' ? AGENTS_HERE_COPY.active : AGENTS_HERE_COPY.pending}
                      </Chip>
                      <span className="min-w-0 flex-1 font-medium text-fg">
                        <UntrustedText text={placesText(approval)} />
                      </span>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`End the replies approved in advance ${placesText(approval).replace(/^In/u, 'in')}`}
                        loading={flow.busy === approval.id}
                        disabled={flow.busy !== null && flow.busy !== approval.id}
                        onClick={() => endOne(approval)}
                      >
                        {AGENTS_HERE_COPY.endOne}
                      </Button>
                    </div>
                    <Facts>
                      <Fact name={AGENTS_HERE_COPY.answerWith}>
                        <span className="flex flex-col gap-(--cue-space-1)">
                          {approval.contents.map((content) => (
                            <UntrustedText
                              key={content.digest}
                              text={content.kind === 'reaction' ? `a :${content.text}: reaction` : `“${content.text}”`}
                            />
                          ))}
                        </span>
                      </Fact>
                      <Fact name={AGENTS_HERE_COPY.howOften}>
                        <span className="flex flex-col gap-(--cue-space-1)">
                          <span>{`At most ${approval.limits.perHour} an hour`}</span>
                          <span className="text-(length:--cue-text-label) text-fg-muted">
                            {`${approval.limits.perDay} a day, ${approval.limits.perThread} in each thread · ${approval.usesToday} used today`}
                          </span>
                        </span>
                      </Fact>
                      <Fact name={AGENTS_HERE_COPY.ends}>
                        {approval.expiresAt === null ? (
                          `${approval.limits.expiresDays} days after you approve it`
                        ) : (
                          <span className="flex flex-col gap-(--cue-space-1)">
                            <span>{endsIn(approval.expiresAt, Date.now())}</span>
                            <span className="text-(length:--cue-text-label) text-fg-muted">
                              {when(approval.expiresAt)}
                            </span>
                          </span>
                        )}
                      </Fact>
                    </Facts>
                  </li>
                ))}
              </ul>
            </Panel>
          )
        }
      </Pending>
      {confirming ? (
        <Dialog.Root open onOpenChange={(next) => setConfirming(next)}>
          <Dialog.Content width="sm" showCloseButton={false}>
            <Dialog.Title>{AGENTS_HERE_COPY.endAllTitle}</Dialog.Title>
            <Dialog.Description>{AGENTS_HERE_COPY.endAllElsewhere(elsewhere)}</Dialog.Description>
            <Dialog.Footer>
              <Button variant="ghost" onClick={() => setConfirming(false)}>
                {AGENTS_HERE_COPY.keepThem}
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  setConfirming(false);
                  endAll();
                }}
              >
                {AGENTS_HERE_COPY.endAll}
              </Button>
            </Dialog.Footer>
          </Dialog.Content>
        </Dialog.Root>
      ) : null}
      {flow.view}
    </TenantGroup>
  );
}
