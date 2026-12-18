/**
 * Add a subscriber… (workflows design W29, W30, §11.2): a new subscriber, given namespaces and the patterns it receives
 * inside them, live on this Mac or by signed webhook. Each pattern is checked as the person types it, with the event
 * service's own `canonicalEventPattern`, so a pattern outside the namespaces given is refused before anything is sent.
 * Adding stores an inert version: it receives nothing until the person approves it (Approve…). Its token, signing secret
 * and secret URL are made at a terminal, never here.
 *
 * Everything typed here is the person's own: an id, a port, origins, an address, names and patterns.
 *
 * Workspaces (design 2026-11-06-workspaces WS19, §12; N14 2): a subscriber belongs to one workspace, the one in view, which
 * the title names, or the one the person chooses in All among two or more, and receives only that workspace's events. The
 * add says it, as the event service refuses one with none when there are several.
 */
import { Button, Checkbox, Field, FieldDescription, FieldError, FieldLabel, Input, Textarea } from '@cueplusplus/ui';
import { Globe, Monitor } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useBridge } from '../../bridge-context.tsx';
import { type JourneyDone, JourneyShell } from '../../components/Journey.tsx';
import { JourneyChoices, JourneyQuestion, JourneyTicked } from '../../components/JourneyParts.tsx';
import type { PageHelpContent } from '../../components/PageHelp.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { isSubscriberId } from '../../grammar.ts';
import { errorMessage, type JsonDocument } from '../../ipc.ts';
import { plainItemRefusal } from '../../item-refusals.ts';
import { canonicalEventPattern, isEventSegment, RESERVED_NAMESPACES } from '../../workflows/patterns.ts';
import { useTenantView } from '../tenant/TenantProvider.tsx';
import { Problem } from './parts.tsx';

export const ADD_SUBSCRIBER_COPY = {
  title: 'Add an event subscriber',
  /** The title where the workspace is known from where the person is, and not asked (N14 2). */
  titleIn: (workspace: string) => `Add an event subscriber · ${workspace}`,
  whereTitle: 'Where does it run?',
  runsHere: 'On this Mac',
  liveSub: 'An app here listens for events',
  runsElsewhere: 'Elsewhere',
  webhookSub: 'A web address gets them',
  getsTitle: 'What does it get?',
  nameTitle: 'What is it called?',
  goesHere: 'Where does it listen?',
  goesElsewhere: 'Where does it get them?',
  portIs: (port: number) => `Port ${port}`,
  doneLabels: {
    workspace: 'Workspace',
    where: 'Runs',
    gets: 'Gets',
    name: 'Name',
    goes: 'Where it goes',
  },
  next: 'Next',
  later: 'Later',
  approve: 'Approve…',
  addedWaits: (id: string) => `${id} is added. It gets nothing until you approve it.`,
  back: 'Back',
  workspace: 'Which workspace is it in?',
  id: 'Its name',
  idHint: 'Letters, digits, ., _, :, @ and -: it keeps this name for good.',
  idWrong: 'Letters, digits, ., _, :, @ and -, starting with a letter or digit.',
  idTaken: 'A subscriber has this name already.',
  where: 'Where it receives them',
  live: 'Live on this Mac: a page or a program here, sent each event as it happens',
  webhook: 'By signed webhook: a program elsewhere, at its address',
  port: 'Its port on this Mac',
  portHint: 'It listens on 127.0.0.1 at this port.',
  portWrong: 'A port from 1 to 65535.',
  origins: 'The pages that may connect',
  originsHint: 'One exact origin a line, such as http://localhost:3000. None: no browser page may connect.',
  originWrong: (line: number) => `Line ${line} is not an exact http or https origin.`,
  replay: 'It may catch up on the last',
  replayHint: 'Hours, from 1 to 168: what it missed while away, sent again when it reconnects.',
  replayWrong: 'From 1 to 168 hours.',
  url: 'Its address',
  urlHint: 'https://…, or http:// to 127.0.0.1 on this Mac. A secret address is set at your terminal once it is added.',
  urlWrong: 'An https address, or http to 127.0.0.1 or [::1].',
  addresses: 'The addresses it may resolve to',
  addressesHint: 'One IP address a line: Agent Comms posts only to these.',
  addressesWrong: 'At least one IP address, one a line.',
  retries: 'Tries before it gives up',
  retriesWrong: 'From 1 to 20.',
  namespaces: 'Its namespaces',
  namespacesHint:
    'One a line, such as acme: the first part of an event’s name. It receives events from these namespaces and no other.',
  namespaceWrong: (line: number) =>
    `Line ${line}: lowercase letters, digits, _ and -, starting with a letter; not one kept for Agent Comms (agentcomms, com).`,
  namespacesCount: 'From 1 to 8 namespaces.',
  patterns: 'What it receives',
  patternsHint:
    'One pattern a line: namespace.workflow.step.event, where * stands for one part. acme.client-asks.*.* is every event of client-asks; *.*.*.failed every failed step.',
  patternWrong: (line: number, why: string) => `Line ${line}: ${why}.`,
  patternsCount: 'From 1 to 32 patterns.',
  content: 'It may receive what senders wrote',
  contentHint:
    'Only where a workflow’s Raise an event step declares it, inside the untrusted-content envelope. Off: closed values only.',
  add: 'Add it',
  cancel: 'Cancel',
  unreadable: 'That answer could not be read.',
} as const;

/** The sub-page's help (0.37 design §1): the line that stood under its heading, and its steps. */
export const ADD_SUBSCRIBER_HELP: PageHelpContent = {
  what: [
    'A subscriber is a program that receives the events your workflows raise: one on this Mac, live, or one elsewhere, by a signed webhook.',
    'It receives nothing until you approve what it asks for.',
    'It belongs to one workspace, and receives only the events of workflows in it: the one in view, or in All workspaces, the one you choose.',
  ],
  steps: [
    'Give it a name. It keeps this name for good.',
    'Say where it receives events: live on this Mac, at a port, or by a signed webhook, at its address.',
    'Say what it receives: its namespaces, the first part of an event’s name, and the patterns of the events it wants.',
    'Add it, then Approve… it on the list of subscribers.',
  ],
};

/** The lines of a text box, each trimmed, the empty ones left out, with the line each was on. */
function lines(text: string): { line: number; value: string }[] {
  return text
    .split('\n')
    .flatMap((value, index) => (value.trim() === '' ? [] : [{ line: index + 1, value: value.trim() }]));
}

/** Sorted and unique, as the event service keeps every list of a subscriber. */
function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}

function exactOrigin(value: string): boolean {
  try {
    const parsed = new URL(value);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.origin === value;
  } catch {
    return false;
  }
}

function webhookUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    if (parsed.protocol === 'https:') return true;
    return parsed.protocol === 'http:' && (parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]');
  } catch {
    return false;
  }
}

const whole = (value: string, least: number, most: number): number | null => {
  if (!/^\d{1,6}$/u.test(value.trim())) return null;
  const n = Number(value.trim());
  return n >= least && n <= most ? n : null;
};

const HOUR_MS = 3_600_000;

type Step = 'workspace' | 'where' | 'gets' | 'name' | 'goes';

/**
 * The journey (screens rework design 2026-11-16, J1; board `workspace-settings.html` Event subscribers · add): which
 * workspace only in All among several; where it runs; what it gets; what it is called; where it goes, which adds it.
 * Added, it gets nothing until it is approved: Approve… opens the review on the list, and its token or signing secret
 * is made under its Secrets, at a terminal, as before.
 */
export function AddSubscriber({
  taken,
  onClose,
  onAdded,
  onApprove,
}: {
  taken: ReadonlySet<string>;
  onClose: () => void;
  onAdded: (subscriberId: string) => Promise<void>;
  /** Approve… once it is added: the review of what it asks for. */
  /** Approve…, the journey's next step: the subscriber it added, and its kind, for the secret that follows approval. */
  onApprove: (subscriberId: string, kind: 'sse' | 'webhook') => void;
}) {
  const bridge = useBridge();
  const { view, tenants, supported } = useTenantView();
  // Which workspace it goes in (N14 2): the one in view, or the only one; asked only in All, among two or more.
  const fixed = view.kind === 'one' ? view.word : tenants.length === 1 ? (tenants[0]?.word ?? null) : null;
  const asks = supported && fixed === null && tenants.length > 1;
  const [picked, setInto] = useState<string | null>(null);
  const into = fixed ?? picked;
  const intoTenant = tenants.find((each) => each.word === into) ?? null;
  const [id, setId] = useState('');
  const [kind, setKind] = useState<'sse' | 'webhook'>('sse');
  const [port, setPort] = useState('4801');
  const [origins, setOrigins] = useState('');
  const [replay, setReplay] = useState('24');
  const [url, setUrl] = useState('');
  const [addresses, setAddresses] = useState('');
  const [retries, setRetries] = useState('5');
  const [namespaces, setNamespaces] = useState('');
  const [patterns, setPatterns] = useState('');
  const [content, setContent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [index, setIndex] = useState(0);
  const [added, setAdded] = useState<string | null>(null);

  const name = id.trim();
  const idWrong = name !== '' && !isSubscriberId(name);
  const idTaken = taken.has(name);
  const portValue = whole(port, 1, 65_535);
  const originLines = lines(origins);
  const badOrigin = originLines.find((each) => !exactOrigin(each.value));
  const replayHours = whole(replay, 1, 168);
  const urlWrong = url.trim() !== '' && !webhookUrl(url.trim());
  const addressLines = lines(addresses);
  const addressesWrong = addressLines.some((each) => /\s/u.test(each.value));
  const retryLimit = whole(retries, 1, 20);
  const namespaceLines = lines(namespaces);
  const badNamespace = namespaceLines.find(
    (each) => !isEventSegment(each.value) || (RESERVED_NAMESPACES as readonly string[]).includes(each.value),
  );
  const givenNamespaces = sortedUnique(namespaceLines.map((each) => each.value));
  const namespacesCount = givenNamespaces.length < 1 || givenNamespaces.length > 8;
  // Each pattern is checked as it is typed, against the namespaces given: the event service's own check.
  const patternLines = lines(patterns).map((each) => ({
    ...each,
    checked: canonicalEventPattern(each.value, givenNamespaces),
  }));
  const badPattern = patternLines.find((each) => !each.checked.ok);
  const givenPatterns = sortedUnique(patternLines.map((each) => each.value));
  const patternsCount = givenPatterns.length < 1 || givenPatterns.length > 32;

  const goes =
    kind === 'sse'
      ? portValue !== null && badOrigin === undefined && replayHours !== null
      : url.trim() !== '' && !urlWrong && addressLines.length > 0 && !addressesWrong && retryLimit !== null;
  const ready =
    (!supported || tenants.length === 0 || into !== null) &&
    name !== '' &&
    !idWrong &&
    !idTaken &&
    goes &&
    badNamespace === undefined &&
    !namespacesCount &&
    badPattern === undefined &&
    !patternsCount;

  const document = (): JsonDocument => {
    const events = { namespaces: givenNamespaces, patterns: givenPatterns, content: content ? 'enveloped' : 'none' };
    if (kind === 'sse')
      return {
        subscriberId: name,
        version: 1,
        kind: 'sse',
        authority: { host: '127.0.0.1', port: portValue },
        origins: sortedUnique(originLines.map((each) => each.value)),
        retentionMs: (replayHours ?? 24) * HOUR_MS,
        events,
      };
    return {
      subscriberId: name,
      version: 1,
      kind: 'webhook',
      url: { kind: 'plain', value: url.trim() },
      approvedAddressSet: sortedUnique(addressLines.map((each) => each.value)),
      signing: 'standard-webhooks',
      retryLimit,
      events,
    };
  };

  const add = async () => {
    if (!ready) return;
    setBusy(true);
    setProblem(null);
    try {
      const result = await bridge.cli({
        kind: 'eventsSubscriberAdd',
        document: document(),
        ...(supported && into !== null ? { tenant: into } : {}),
      });
      if (result.status !== 'ok') {
        setProblem(result.status === 'failed' ? plainItemRefusal(result.message) : ADD_SUBSCRIBER_COPY.unreadable);
        return;
      }
      setAdded(name);
      await onAdded(name);
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const C = ADD_SUBSCRIBER_COPY;
  // The steps it asks, in the board's order: which workspace (only in All, among several), where it runs, what it gets,
  // what it is called, then where it goes, which adds it; added, what is left is its approval.
  const steps: Step[] = [...(asks ? (['workspace'] as const) : []), 'where', 'gets', 'name', 'goes'];
  const at: Step | 'added' = added !== null ? 'added' : (steps[index] ?? 'goes');
  const step = Math.min(index, steps.length - 1) + 1;
  const where = intoTenant?.label ?? null;
  const title = supported && !asks && where !== null ? C.titleIn(where) : C.title;
  const answered: Partial<Record<Step, boolean>> = {
    workspace: into !== null,
    where: true,
    gets: badNamespace === undefined && !namespacesCount && badPattern === undefined && !patternsCount,
    name: name !== '' && !idWrong && !idTaken,
    goes: goes,
  };
  const go = (to: number) => setIndex(Math.max(0, Math.min(to, steps.length - 1)));
  const done: JourneyDone[] = steps.slice(0, at === 'added' ? steps.length : index).map((each, place) => ({
    id: each,
    label: C.doneLabels[each],
    value:
      each === 'workspace' ? (
        <UntrustedText text={where ?? ''} />
      ) : each === 'where' ? (
        kind === 'sse' ? (
          C.runsHere
        ) : (
          C.runsElsewhere
        )
      ) : each === 'gets' ? (
        <UntrustedText text={givenPatterns.join(', ')} />
      ) : each === 'name' ? (
        <UntrustedText text={name} />
      ) : kind === 'sse' ? (
        <UntrustedText text={[C.portIs(portValue ?? 0), ...originLines.map((line) => line.value)].join(' · ')} />
      ) : (
        <UntrustedText text={url.trim()} />
      ),
    ...(at === 'added' ? {} : { onChange: () => go(place) }),
  }));

  let question: ReactNode = null;
  let actions: ReactNode = null;
  const back =
    index === 0 ? (
      <Button variant="secondary" onClick={onClose}>
        {C.cancel}
      </Button>
    ) : (
      <Button variant="secondary" disabled={busy} onClick={() => go(index - 1)}>
        {C.back}
      </Button>
    );
  const next = (
    <Button variant="primary" disabled={answered[at as Step] !== true} onClick={() => go(index + 1)}>
      {C.next}
    </Button>
  );
  if (at === 'workspace') {
    question = (
      <JourneyQuestion title={C.workspace}>
        <JourneyChoices
          label={C.workspace}
          value={picked}
          onPick={(value) => setInto(value)}
          choices={tenants.map((tenant) => ({ value: tenant.word, label: tenant.label }))}
        />
      </JourneyQuestion>
    );
    actions = (
      <>
        {back}
        {next}
      </>
    );
  } else if (at === 'where') {
    question = (
      <JourneyQuestion title={C.whereTitle}>
        <JourneyChoices
          label={C.whereTitle}
          value={kind}
          onPick={(value) => setKind(value as 'sse' | 'webhook')}
          choices={[
            { value: 'sse', label: C.runsHere, sub: C.liveSub, tile: <KindTile icon={Monitor} /> },
            { value: 'webhook', label: C.runsElsewhere, sub: C.webhookSub, tile: <KindTile icon={Globe} /> },
          ]}
        />
      </JourneyQuestion>
    );
    actions = (
      <>
        {back}
        {next}
      </>
    );
  } else if (at === 'gets') {
    question = (
      <JourneyQuestion title={C.getsTitle}>
        <Field name="subscriber-namespaces" invalid={badNamespace !== undefined}>
          <FieldLabel>{C.namespaces}</FieldLabel>
          <Textarea
            aria-label={C.namespaces}
            className="w-full font-mono"
            rows={2}
            spellCheck={false}
            value={namespaces}
            onChange={(event) => setNamespaces(event.target.value)}
          />
          <FieldDescription>{C.namespacesHint}</FieldDescription>
          <FieldError
            issues={
              badNamespace !== undefined
                ? [{ message: C.namespaceWrong(badNamespace.line) }]
                : namespaceLines.length > 0 && namespacesCount
                  ? [{ message: C.namespacesCount }]
                  : []
            }
          />
        </Field>
        <Field name="subscriber-patterns" invalid={badPattern !== undefined}>
          <FieldLabel>{C.patterns}</FieldLabel>
          <Textarea
            aria-label={C.patterns}
            className="w-full font-mono"
            rows={3}
            spellCheck={false}
            value={patterns}
            onChange={(event) => setPatterns(event.target.value)}
          />
          <FieldDescription>{C.patternsHint}</FieldDescription>
          <FieldError
            issues={
              badPattern !== undefined && !badPattern.checked.ok
                ? [{ message: C.patternWrong(badPattern.line, badPattern.checked.message) }]
                : patternLines.length > 0 && patternsCount
                  ? [{ message: C.patternsCount }]
                  : []
            }
          />
        </Field>
        <Checkbox label={C.content} checked={content} onCheckedChange={(checked: boolean) => setContent(checked)} />
      </JourneyQuestion>
    );
    actions = (
      <>
        {back}
        {next}
      </>
    );
  } else if (at === 'name') {
    question = (
      <JourneyQuestion title={C.nameTitle}>
        <Field name="subscriber-id" invalid={idWrong || idTaken}>
          <FieldLabel>{C.id}</FieldLabel>
          <Input value={id} spellCheck={false} autoComplete="off" onValueChange={(value: string) => setId(value)} />
          <FieldDescription>{C.idHint}</FieldDescription>
          <FieldError issues={idWrong ? [{ message: C.idWrong }] : idTaken ? [{ message: C.idTaken }] : []} />
        </Field>
      </JourneyQuestion>
    );
    actions = (
      <>
        {back}
        {next}
      </>
    );
  } else if (at === 'goes') {
    question = (
      <JourneyQuestion title={kind === 'sse' ? C.goesHere : C.goesElsewhere}>
        {kind === 'sse' ? (
          <>
            <Field name="subscriber-port" invalid={portValue === null}>
              <FieldLabel>{C.port}</FieldLabel>
              <Input
                className="w-28"
                inputMode="numeric"
                value={port}
                onValueChange={(value: string) => setPort(value)}
              />
              <FieldError issues={portValue === null ? [{ message: C.portWrong }] : []} />
            </Field>
            <Field name="subscriber-origins" invalid={badOrigin !== undefined}>
              <FieldLabel>{C.origins}</FieldLabel>
              <Textarea
                aria-label={C.origins}
                className="w-full font-mono"
                rows={2}
                spellCheck={false}
                value={origins}
                onChange={(event) => setOrigins(event.target.value)}
              />
              <FieldDescription>{C.originsHint}</FieldDescription>
              <FieldError issues={badOrigin === undefined ? [] : [{ message: C.originWrong(badOrigin.line) }]} />
            </Field>
            <Field name="subscriber-replay" invalid={replayHours === null}>
              <FieldLabel>{C.replay}</FieldLabel>
              <Input
                className="w-28"
                inputMode="numeric"
                value={replay}
                onValueChange={(value: string) => setReplay(value)}
              />
              <FieldError issues={replayHours === null ? [{ message: C.replayWrong }] : []} />
            </Field>
          </>
        ) : (
          <>
            <Field name="subscriber-url" invalid={urlWrong}>
              <FieldLabel>{C.url}</FieldLabel>
              <Input
                value={url}
                spellCheck={false}
                autoComplete="off"
                onValueChange={(value: string) => setUrl(value)}
              />
              <FieldDescription>{C.urlHint}</FieldDescription>
              <FieldError issues={urlWrong ? [{ message: C.urlWrong }] : []} />
            </Field>
            <Field name="subscriber-addresses" invalid={addressesWrong}>
              <FieldLabel>{C.addresses}</FieldLabel>
              <Textarea
                aria-label={C.addresses}
                className="w-full font-mono"
                rows={2}
                spellCheck={false}
                value={addresses}
                onChange={(event) => setAddresses(event.target.value)}
              />
              <FieldDescription>{C.addressesHint}</FieldDescription>
              <FieldError issues={addressesWrong ? [{ message: C.addressesWrong }] : []} />
            </Field>
            <Field name="subscriber-retries" invalid={retryLimit === null}>
              <FieldLabel>{C.retries}</FieldLabel>
              <Input
                className="w-28"
                inputMode="numeric"
                value={retries}
                onValueChange={(value: string) => setRetries(value)}
              />
              <FieldError issues={retryLimit === null ? [{ message: C.retriesWrong }] : []} />
            </Field>
          </>
        )}
      </JourneyQuestion>
    );
    actions = (
      <>
        {back}
        <Button variant="primary" loading={busy} disabled={!ready} onClick={() => void add()}>
          {C.add}
        </Button>
      </>
    );
  } else if (added !== null) {
    actions = (
      <>
        <Button variant="secondary" onClick={onClose}>
          {C.later}
        </Button>
        <Button variant="primary" onClick={() => onApprove(added, kind)}>
          {C.approve}
        </Button>
      </>
    );
  }

  return (
    <JourneyShell
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={<UntrustedText text={title} />}
      step={step}
      of={steps.length}
      done={done}
      actions={actions}
      end={
        added === null ? undefined : (
          <JourneyTicked>
            <UntrustedText text={C.addedWaits(added)} />
          </JourneyTicked>
        )
      }
    >
      <div className="flex flex-col gap-(--cue-space-4)">
        {question}
        {problem === null ? null : <Problem message={problem} />}
      </div>
    </JourneyShell>
  );
}

function KindTile({ icon: Icon }: { icon: typeof Monitor }) {
  return (
    <span
      aria-hidden="true"
      className="flex size-8 items-center justify-center rounded-control bg-surface-3 text-fg-muted"
    >
      <Icon className="size-icon-md" />
    </span>
  );
}
