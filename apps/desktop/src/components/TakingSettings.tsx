/**
 * Taking messages on an account's page (0.35.0, design 2026-10-26-taking-messages §9; its Taking tab): whether a session
 * must take a message before it acts on it; what a take says to the sender (Slack's 👀, under a reply approved in
 * advance, or nothing); and when a message nobody takes counts — reminded, or only shown under the Queue's Not taken.
 * Settings had a Taking messages part listing every account until the screens rework (design 2026-11-16, S2): each
 * account is its one home now.
 *
 * Each change is core's `taking <account> …`, held in the account page's one draft (`DraftKit.tsx`, the owner's decision
 * of 2026-11-18) until its Review and approve: requiring a take, saying nothing, a shorter wait and a reminder apply at
 * once; letting sessions act without taking, a 👀 on taking, a longer wait and no reminder loosen, and are approved with
 * the page's set — in Terminal where nothing attests the app. Core judges a wait by the one in force, so a change of it
 * always carries its answer. The 👀 is never posted by this setting itself: it is made only under a standing approval the
 * person made at their terminal (§7), and the line beside it names the one it would use. The reminder is the event
 * service's, and says so when it is not running.
 *
 * The rows show the settings and nothing that explains them (screen text design 2026-11-13, T1): what each means is in
 * the part's help, How it works, beside its name on an account's page.
 */
import { Chip, Radio, RadioGroup, Row, Select, Switch } from '@cueplusplus/ui';
import { type ReactNode, useId, useState } from 'react';
import type { StandingReport, StandingView } from '../cli-types.ts';
import { type Loadable, useAppData } from '../data.tsx';
import { supports } from '../gates.ts';
import { useCall } from '../hooks/use-call.ts';
import { useReloadOnReturn } from '../hooks/use-reload-on-return.ts';
import type { Call, TakingSetting } from '../ipc.ts';
import { eyesLine } from '../messages/eyes.ts';
import { readTaking, type TakingRead, type TakingSettingView } from '../messages/read.ts';
import { STANDING_LIST as STANDING, TAKING_READ as TAKING } from '../screen-reads.ts';
import { DraftMark, type DraftOp, type DraftRow, useDraftPart } from './DraftKit.tsx';
import { LoadingPanelRows } from './Loading.tsx';
import { PartHelp } from './PartHeading.tsx';
import { ScreenState } from './ScreenState.tsx';
import { SectionPanel } from './SectionPanel.tsx';
import { UntrustedText } from './UntrustedText.tsx';

export const TAKING_COPY = {
  title: 'Taking messages',
  intro:
    'When several sessions read the same message, the first to take it has it. The others see that it is taken, and leave it. A session that finds a message isn’t for it hands it back, saying why, and it is open again.',
  flowTaken: [
    ['Waiting to be taken', 'warn'],
    ['Taken by one session', 'accent'],
    ['Answered', 'ok'],
    ['Done', 'ok'],
  ] as const,
  flowBack: [
    ['Taken', 'accent'],
    ['Handed back, with a reason', 'warn'],
    ['Waiting to be taken again', 'warn'],
  ] as const,
  or: 'or',
  forWhich: 'Taking is for Gmail mailboxes, and Slack and Resend accounts.',
  must: 'A session must take a message before it acts on it',
  mustTerm: 'Must take first',
  mustMeans:
    'Reading stays open to every session. Reacting, replying, drafting, sending or marking a message done needs that session to take it first.',
  gives:
    'Off unless you turn it on. Turned on, a session takes a message before it replies, so Agent Comms knows which message the reply answers. If that message is in another workspace, you are asked first.',
  says: 'When a session takes one',
  eyes: 'Say so to the sender with 👀',
  eyesHint:
    'A 👀 reaction under their message, as the Agent Comms app, once per message — made only under a reply you approved in advance.',
  nothing: 'Say nothing',
  nothingHint: 'The sender sees nothing until a reply comes.',
  mailSays: 'Says nothing to the sender.',
  mailTerm: 'Email',
  mailSaysHint:
    'Email has no reactions, so taking an email tells its sender nothing. They hear back when you approve a reply.',
  noEyesApproval:
    'None yet: no reply you approved in advance here holds a 👀, so none would be posted. Make one at your terminal.',
  nobody: 'A message nobody takes',
  within: 'Within',
  thenWord: 'then',
  remind: 'remind me',
  queue: 'put it in the Queue',
  nobodyHint:
    'Remind me: a notice on this Mac. Put it in the Queue: no notice. Either way it shows under Queue → Not taken, and Messages’ Nobody took it.',
  onlyWhenMust: 'This counts only while a session must take a message first.',
  needsService: 'Reminders come from the event service.',
  serviceAbsent: 'The event service isn’t installed, so nobody is reminded and Not taken stays empty.',
  serviceOff:
    'The event service isn’t running now: until it runs, nobody is reminded. Switch it on in Settings → Event service.',
  serviceWindows: 'The event service doesn’t run on this computer, so nobody is reminded here.',
  problems: 'Some taking settings could not be read, so they count as the stricter value:',
  none: 'No account here takes messages.',
  howItWorks: 'How taking works',
  settingsMean: 'What the settings mean',
  sessions: 'What sessions can do with a message',
  sessionWords: [
    ['Take it', 'The answer is “taken”, or that another session or you have it. Only one session gets “taken”.'],
    [
      'Hand it back',
      'With a reason, such as “not mine”. The reason shows in the message’s story and on Messages; a note it adds is shown to you alone.',
    ],
    ['Ask who has it', 'Before it starts, so it doesn’t do work another session is doing.'],
    ['Mark it done', 'Other sessions then stay away from it.'],
  ] as const,
  sessionsFoot:
    'Through Agent Comms’ Gmail, Slack and Resend servers, in every app you connected, and the same at a terminal. A session that doesn’t take a message can still read it. Who has a message, Take back, Give to… and I’ll handle it are in Messages.',
} as const;

/** The waits the person chooses from, in minutes: core takes 5 to 240. */
const WAITS = [5, 15, 30, 60, 120, 240] as const;

function waitWords(minutes: number): string {
  if (minutes % 60 === 0) return minutes === 60 ? '1 hour' : `${minutes / 60} hours`;
  return `${minutes} minutes`;
}

/** What the draft holds for one account: each setting, where it differs from what is saved. */
interface TakingDraft {
  readonly require?: boolean;
  readonly acknowledge?: 'eyes' | 'nothing';
  readonly unclaimed?: number;
  readonly notify?: boolean;
}

/** The account's settings as the draft would leave them. */
function drafted(view: TakingSettingView, draft: TakingDraft): TakingSettingView {
  return {
    ...view,
    required: draft.require ?? view.required,
    acknowledge: draft.acknowledge ?? view.acknowledge,
    unclaimed: {
      ...view.unclaimed,
      afterMinutes: draft.unclaimed ?? view.unclaimed.afterMinutes,
      notify: draft.notify ?? view.unclaimed.notify,
    },
  };
}

/**
 * What the draft comes to, a change per setting in the rows' order, each `taking <account> …`: one that loosens — no take
 * required, a 👀, any wait (core judges it by the one in force), no reminder — carries its answer for the page's set.
 */
function takingOps(view: TakingSettingView, draft: TakingDraft): DraftOp[] {
  const account = view.account;
  const op = (
    setting: TakingSetting,
    row: Omit<DraftRow, 'id' | 'group' | 'groupTitle'>,
    loosens: boolean,
  ): DraftOp => {
    const call: Extract<Call, { kind: 'takingChange' }> = { kind: 'takingChange', account, change: setting };
    return {
      id: `taking:${setting.setting}`,
      rows: [{ id: `taking:${setting.setting}`, group: 'taking', groupTitle: TAKING_COPY.title, ...row }],
      prepare: call,
      answer: loosens ? (approvalId) => ({ ...call, appApproval: approvalId }) : undefined,
    };
  };
  const ops: DraftOp[] = [];
  if (draft.require !== undefined && draft.require !== view.required) {
    const said = (on: boolean) => (on ? TAKING_ROW_COPY.required : TAKING_ROW_COPY.notRequired);
    ops.push(
      op(
        { setting: 'require', on: draft.require },
        { title: TAKING_COPY.must, now: said(view.required), after: said(draft.require), waits: !draft.require },
        !draft.require,
      ),
    );
  }
  if (draft.acknowledge !== undefined && draft.acknowledge !== view.acknowledge) {
    const said = (value: string) => (value === 'eyes' ? TAKING_COPY.eyes : TAKING_COPY.nothing);
    const eyes = draft.acknowledge === 'eyes';
    ops.push(
      op(
        { setting: 'acknowledge', acknowledge: draft.acknowledge },
        { title: TAKING_COPY.says, now: said(view.acknowledge), after: said(draft.acknowledge), waits: eyes },
        eyes,
      ),
    );
  }
  if (draft.unclaimed !== undefined && draft.unclaimed !== view.unclaimed.afterMinutes) {
    ops.push(
      op(
        { setting: 'unclaimed', minutes: draft.unclaimed },
        {
          title: `${TAKING_COPY.nobody}: ${TAKING_COPY.within.toLowerCase()}`,
          now: waitWords(view.unclaimed.afterMinutes),
          after: waitWords(draft.unclaimed),
          waits: draft.unclaimed > view.unclaimed.afterMinutes,
        },
        true,
      ),
    );
  }
  if (draft.notify !== undefined && draft.notify !== view.unclaimed.notify) {
    const said = (on: boolean) => (on ? TAKING_COPY.remind : TAKING_COPY.queue);
    ops.push(
      op(
        { setting: 'notify', on: draft.notify },
        {
          title: `${TAKING_COPY.nobody}: ${TAKING_COPY.thenWord}`,
          now: said(view.unclaimed.notify),
          after: said(draft.notify),
          waits: !draft.notify,
        },
        !draft.notify,
      ),
    );
  }
  return ops;
}

/** Where the event service stands, for the reminder's line. */
function useServiceLine(): string | null {
  const { installation, eventService } = useAppData();
  const present = installation.state === 'ready' && installation.value.present.includes('events-daemon');
  if (!present || eventService === 'absent') return TAKING_COPY.serviceAbsent;
  if (eventService.state !== 'ready') return null;
  if (!eventService.value.available) return TAKING_COPY.serviceWindows;
  return eventService.value.status === 'running' || eventService.value.status === 'stopping'
    ? null
    : TAKING_COPY.serviceOff;
}

/** One setting changed in the draft: back to what is saved, it is no change. */
type Change = (setting: TakingSetting) => void;

/** When a session takes one: Slack's 👀 or nothing; mail, which says nothing. */
function WhenTaken({
  view,
  saved,
  standing,
  eyes,
  change,
}: {
  view: TakingSettingView;
  saved: TakingSettingView;
  standing: readonly StandingView[] | null;
  eyes: string | null;
  change: Change;
}) {
  return (
    <span className="flex min-w-0 flex-1 flex-col gap-(--cue-space-2)">
      <span className="flex flex-wrap items-center gap-(--cue-space-2)">
        <span className="font-medium text-fg">{TAKING_COPY.says}</span>
        {view.acknowledge === saved.acknowledge ? null : <DraftMark />}
      </span>
      {view.channel === 'slack' ? (
        <>
          <RadioGroup
            aria-label={`${TAKING_COPY.says}, in ${view.account}`}
            className="flex flex-col gap-(--cue-space-2)"
            value={view.acknowledge}
            onValueChange={(value) =>
              change({ setting: 'acknowledge', acknowledge: value === 'eyes' ? 'eyes' : 'nothing' })
            }
          >
            <Radio value="eyes" label={TAKING_COPY.eyes} />
            <Radio value="nothing" label={TAKING_COPY.nothing} />
          </RadioGroup>
          {standing === null ? null : (
            <span className="text-(length:--cue-text-label) text-fg-muted" data-slot="eyes-approval">
              <UntrustedText text={eyes ?? TAKING_COPY.noEyesApproval} />
            </span>
          )}
        </>
      ) : (
        <span className="text-fg-muted">{TAKING_COPY.mailSays}</span>
      )}
    </span>
  );
}

/** A message nobody takes: within how long, then a reminder or only the Queue; and what the reminder needs, if missing. */
function NobodyTakes({
  view,
  saved,
  change,
  title = TAKING_COPY.nobody,
}: {
  view: TakingSettingView;
  saved: TakingSettingView;
  change: Change;
  title?: string;
}) {
  const service = useServiceLine();
  const waits = [...new Set<number>([...WAITS, saved.unclaimed.afterMinutes, view.unclaimed.afterMinutes])].sort(
    (a, b) => a - b,
  );
  const moved =
    view.unclaimed.afterMinutes !== saved.unclaimed.afterMinutes || view.unclaimed.notify !== saved.unclaimed.notify;
  return (
    <span className="flex min-w-0 flex-1 flex-col gap-(--cue-space-2)">
      <span className="flex flex-wrap items-center gap-(--cue-space-2)">
        <span className="font-medium text-fg">{title}</span>
        {moved ? <DraftMark /> : null}
      </span>
      <span className="flex flex-wrap items-center gap-(--cue-space-2)">
        <span className="text-fg-muted">{TAKING_COPY.within}</span>
        <Select
          aria-label={`How long, in ${view.account}`}
          size="sm"
          className="w-auto"
          items={waits.map((minutes) => ({ value: String(minutes), label: waitWords(minutes) }))}
          value={String(view.unclaimed.afterMinutes)}
          onValueChange={(value) => {
            const minutes = Number(value);
            if (Number.isInteger(minutes)) change({ setting: 'unclaimed', minutes });
          }}
        />
        <span className="text-fg-muted">{TAKING_COPY.thenWord}</span>
        <Select
          aria-label={`Then, in ${view.account}`}
          size="sm"
          className="w-auto"
          items={[
            { value: 'remind', label: TAKING_COPY.remind },
            { value: 'queue', label: TAKING_COPY.queue },
          ]}
          value={view.unclaimed.notify ? 'remind' : 'queue'}
          onValueChange={(value) => change({ setting: 'notify', on: value === 'remind' })}
        />
      </span>
      {service === null ? null : (
        <span className="text-(length:--cue-text-label) text-warn" data-slot="needs-service">
          {`${TAKING_COPY.needsService} ${service}`}
        </span>
      )}
    </span>
  );
}

/** One account's three settings, each a row, as the draft would leave them: what they mean is in the part's help. */
function TakingAccount({
  view,
  saved,
  standing,
  change,
}: {
  view: TakingSettingView;
  saved: TakingSettingView;
  standing: readonly StandingView[] | null;
  change: Change;
}) {
  const mustId = useId();
  const eyes = standing === null ? null : eyesLine(standing, view.account);
  return (
    <div className="flex flex-col" data-account={view.account}>
      <Row className="items-start gap-(--cue-space-4) py-(--cue-space-3)">
        <span id={mustId} className="min-w-0 flex-1 font-medium text-fg">
          {TAKING_COPY.must}
        </span>
        {view.required === saved.required ? null : <DraftMark />}
        <Switch
          aria-labelledby={mustId}
          checked={view.required}
          onCheckedChange={(on) => change({ setting: 'require', on })}
        />
      </Row>
      <Row className="items-start gap-(--cue-space-4) py-(--cue-space-3)">
        <WhenTaken view={view} saved={saved} standing={standing} eyes={eyes} change={change} />
      </Row>
      <Row className="items-start gap-(--cue-space-4) py-(--cue-space-3)">
        <NobodyTakes view={view} saved={saved} change={change} />
      </Row>
    </div>
  );
}

/** Core's `taking`, read: what the screen shows, or what went wrong. `enabled` once core takes messages. */
export function useTaking(enabled = true): { result: Loadable<TakingRead>; reload: () => Promise<void> } {
  const read = useCall<unknown>(enabled ? TAKING : null);
  useReloadOnReturn(read.reload);
  const result =
    read.result.state === 'ready'
      ? (() => {
          const value = readTaking(read.result.value);
          return value === null
            ? ({ state: 'error', message: 'The taking settings could not be read.' } as const)
            : ({ state: 'ready', value } as const);
        })()
      : read.result;
  return { result, reload: read.reload };
}

/** The standing approvals, for the 👀 line: read only where a Slack account is shown. */
function useStanding(wanted: boolean): readonly StandingView[] | null {
  const read = useCall<StandingReport>(wanted ? STANDING : null);
  useReloadOnReturn(read.reload);
  return read.result.state === 'ready' && Array.isArray(read.result.value?.approvals)
    ? read.result.value.approvals
    : null;
}

function Problems({ report }: { report: TakingRead }) {
  if (report.problems.length === 0) return null;
  return (
    <div className="flex flex-col gap-(--cue-space-1) rounded-surface bg-(--cue-warn-soft) px-(--cue-space-4) py-(--cue-space-3)">
      <p className="text-warn">{TAKING_COPY.problems}</p>
      <p className="text-fg">
        <UntrustedText text={report.problems.join('\n')} />
      </p>
    </div>
  );
}

/** The way a message goes, as chips: each state, and its tone. */
function FlowChips({
  steps,
  lead,
}: {
  steps: readonly (readonly [string, 'ok' | 'accent' | 'warn'])[];
  lead?: ReactNode;
}) {
  return (
    <span className="flex flex-wrap items-center gap-(--cue-space-2)">
      {lead}
      {steps.map(([step, tone], index) => (
        <span key={step} className="contents">
          {index === 0 ? null : (
            <span aria-hidden="true" className="text-fg-subtle">
              ›
            </span>
          )}
          <Chip tone={tone}>{step}</Chip>
        </span>
      ))}
    </span>
  );
}

/** The words of How it works and of what follows when nobody takes a message (board `Settings`, Taking messages). */
export const TAKING_ROW_COPY = {
  help: 'How it works',
  change: 'Change…',
  done: 'Done',
  required: 'Required',
  notRequired: 'Not required',
  nobody: 'If nobody takes it',
  mustSay: 'A session must take a message first',
  mayActSay: 'A session can act on a message without taking it',
  remindSay: 'you’re reminded',
  queueSay: 'it goes to the Queue',
} as const;

/** Terms and what each means, each meaning a paragraph or more. */
function Meanings({ words }: { words: readonly (readonly [string, readonly string[]])[] }) {
  return (
    <dl className="grid grid-cols-[minmax(0,8rem)_minmax(0,1fr)] gap-x-(--cue-space-4) gap-y-(--cue-space-2)">
      {words.map(([term, meaning]) => (
        <div key={term} className="contents">
          <dt className="font-medium text-fg">{term}</dt>
          <dd className="flex flex-col gap-(--cue-space-1) text-fg-muted">
            {meaning.map((line) => (
              <p key={line}>{line}</p>
            ))}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * What taking is, what sessions can do with a message, and what each setting means: behind a quiet button beside the
 * part's name, on an account's page.
 */
function SessionsHelp() {
  const settings: readonly (readonly [string, readonly string[]])[] = [
    [TAKING_COPY.mustTerm, [TAKING_COPY.mustMeans, TAKING_COPY.gives]],
    [TAKING_COPY.eyes, [TAKING_COPY.eyesHint]],
    [TAKING_COPY.nothing, [TAKING_COPY.nothingHint]],
    [TAKING_COPY.mailTerm, [TAKING_COPY.mailSaysHint]],
    [TAKING_ROW_COPY.nobody, [TAKING_COPY.nobodyHint, TAKING_COPY.onlyWhenMust]],
  ];
  return (
    <PartHelp label={TAKING_ROW_COPY.help} title={TAKING_COPY.howItWorks}>
      <p className="text-fg-muted">{TAKING_COPY.intro}</p>
      <FlowChips steps={TAKING_COPY.flowTaken} />
      <FlowChips steps={TAKING_COPY.flowBack} lead={<span className="text-fg-subtle">{TAKING_COPY.or}</span>} />
      <p className="text-fg-muted">{TAKING_COPY.forWhich}</p>
      <h3 className="font-semibold text-fg">{TAKING_COPY.sessions}</h3>
      <Meanings words={TAKING_COPY.sessionWords.map(([term, meaning]) => [term, [meaning]] as const)} />
      <p className="text-(length:--cue-text-label) text-fg-muted">{TAKING_COPY.sessionsFoot}</p>
      <h3 className="font-semibold text-fg">{TAKING_COPY.settingsMean}</h3>
      <Meanings words={settings} />
    </PartHelp>
  );
}

/**
 * One account's Taking messages, in its Agents here (0.34.0 B2's mirror): the same three settings, the same flow. Shown
 * only once core takes messages; nothing is read before.
 */
export function TakingHere({
  account,
  taking,
  note,
}: {
  account: string;
  /** The page's own read, when it has one (an account page's rail says from it whether taking is required). */
  taking?: { result: Loadable<TakingRead>; reload: () => Promise<void> } | undefined;
  /** A quiet line beside the heading: the account page's "The same as in Settings → Taking messages". */
  note?: string | undefined;
}) {
  const { installation } = useAppData();
  const version = installation.state === 'ready' ? installation.value.version : null;
  if (!supports(version, 'taking')) return null;
  return taking === undefined ? (
    <TakingHereOwnRead account={account} note={note} />
  ) : (
    <TakingHereRead account={account} taking={taking} note={note} />
  );
}

function TakingHereOwnRead({ account, note }: { account: string; note: string | undefined }) {
  return <TakingHereRead account={account} taking={useTaking(true)} note={note} />;
}

function TakingHereRead({
  account,
  taking,
  note,
}: {
  account: string;
  taking: { result: Loadable<TakingRead>; reload: () => Promise<void> };
  note: string | undefined;
}) {
  const { result, reload } = taking;
  const view = result.state === 'ready' ? result.value.accounts.find((each) => each.account === account) : undefined;
  const standing = useStanding(view?.channel === 'slack');
  const [draft, setDraft] = useState<TakingDraft>({});
  useDraftPart('taking', {
    order: 50,
    ops: view === undefined ? [] : takingOps(view, draft),
    discard: () => setDraft({}),
    reload,
  });
  const change: Change = (setting) => {
    if (view === undefined) return;
    setDraft((now) => {
      switch (setting.setting) {
        case 'require': {
          const { require: _dropped, ...rest } = now;
          return setting.on === view.required ? rest : { ...rest, require: setting.on };
        }
        case 'acknowledge': {
          const { acknowledge: _dropped, ...rest } = now;
          return setting.acknowledge === view.acknowledge ? rest : { ...rest, acknowledge: setting.acknowledge };
        }
        case 'unclaimed': {
          const { unclaimed: _dropped, ...rest } = now;
          return setting.minutes === view.unclaimed.afterMinutes ? rest : { ...rest, unclaimed: setting.minutes };
        }
        case 'notify': {
          const { notify: _dropped, ...rest } = now;
          return setting.on === view.unclaimed.notify ? rest : { ...rest, notify: setting.on };
        }
      }
    });
  };
  if (result.state === 'ready' && view === undefined) return null;
  return (
    <SectionPanel
      title={TAKING_COPY.title}
      actions={
        <>
          {note === undefined ? null : <span className="text-(length:--cue-text-label) text-fg-subtle">{note}</span>}
          <SessionsHelp />
        </>
      }
    >
      <ScreenState
        value={result}
        // The account's three settings' rows while they are read.
        loading={<LoadingPanelRows rows={3} end="switch" />}
      >
        {(report) =>
          view === undefined ? null : (
            <>
              <Problems report={report} />
              <TakingAccount view={drafted(view, draft)} saved={view} standing={standing} change={change} />
            </>
          )
        }
      </ScreenState>
    </SectionPanel>
  );
}
