/**
 * The workspace's Event subscribers (workflows design W29–W33, §11.2; Deliveries' Who gets events until the screens
 * rework, design 2026-11-16 §4, moved them into the workspace's settings): each subscriber — a program that receives the events workflows
 * raise — as a list beside the subscriber (screens rework design L1; board `workspace-settings.html`): its page says
 * what it is and how it stands, what it gets and where it goes, and under Secrets a live subscriber's access token or a
 * webhook's signing secret, each made or replaced in the app (`EventSecretSheet`, screens rework §8, DA18 part 2: macOS
 * asks for the device's owner first, and Rust copies a new value to the pasteboard without the window ever holding it);
 * a webhook's secret address is changed from ⋯. + Add is a journey that stores an inert version, then, once its
 * subscription is approved, makes its token or signing secret; Approve… shows what it asks for and is the person's
 * approval; Remove applies at once, a tightening. The sheet itself handles an older event service, a computer that is
 * not a Mac and an app the CLI cannot attest (the terminal).
 *
 * Ids, namespaces and patterns are the person's or an agent's words, shown as text. Nothing here carries a sender's.
 */
import { AlertDialog, Button, Tabs } from '@cueplusplus/ui';
import { Globe, Monitor, Plus, Radio } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useBridge } from '../../bridge-context.tsx';
import { EventSecretSheet } from '../../components/EventSecrets.tsx';
import { Fact, Facts } from '../../components/Facts.tsx';
import { ListDetail } from '../../components/ListDetail.tsx';
import { ListIconButton } from '../../components/ListHeader.tsx';
import { DetailHeader, ListItem, ListItems, NothingOpen, RowLines, StatusMark } from '../../components/ListItems.tsx';
import { NeedsNewerCli } from '../../components/NeedsNewerCli.tsx';
import { PageEmpty, PageError, RowsSkeleton } from '../../components/PageStates.tsx';
import { PartHeading } from '../../components/PartHeading.tsx';
import { RowMenu } from '../../components/RowMenu.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { useListSlot } from '../../components/Workspace.tsx';
import { COPY } from '../../copy.ts';
import { useAppData } from '../../data.tsx';
import { supports } from '../../gates.ts';
import { isSubscriberId } from '../../grammar.ts';
import { useCall } from '../../hooks/use-call.ts';
import { useReloadOnServiceTurn } from '../../hooks/use-reload-on-return.ts';
import { errorMessage, type SecretAction } from '../../ipc.ts';
import { loadedEmptyWhenDown } from '../../service-down.ts';
import type { TenantViewV1 } from '../../tenants.ts';
import { readSubscribers, type SubscriberEntryV2 } from '../../workflows/types.ts';
import { useTenantView } from '../tenant/TenantProvider.tsx';
import { AddSubscriber } from './AddSubscriber.tsx';
import { Problem, Short } from './parts.tsx';
import { type PreparedSubscription, prepareSubscription, SubscriptionReview } from './SubscriptionReview.tsx';

export const SUBSCRIBERS_COPY = {
  /** Their part's name in the workspace's settings (screens rework design §4). */
  title: 'Event subscribers',
  // In the page's help since 0.37 (`DELIVERIES_HELP` in `Deliveries.tsx`), with how to use the page.
  intro:
    'A subscriber is a program that receives the events your workflows raise: one on this Mac, live, or one elsewhere, by a signed webhook. Each receives only the events you approved for it.',
  add: 'Add a subscriber…',
  choose: 'Choose a subscriber',
  about: 'About',
  secrets: 'Secrets',
  partsOf: (id: string) => `Parts of ${id}`,
  gets: 'Gets',
  goes: 'Where it goes',
  listensOn: 'Listens on',
  sendsTo: 'Sends to',
  waiting: 'Waiting',
  lastDelivery: 'Last delivery',
  noneYet: 'None yet',
  onThisMac: 'On this Mac',
  elsewhere: 'Elsewhere',
  port: (port: number) => `port ${port}`,
  empty: 'No subscriber yet.',
  emptyHere: 'No subscriber here yet.',
  inWorkspace: (label: string) => `In ${label}`,
  inNoWorkspace: 'In no workspace',
  unreadable: 'The subscribers could not be read.',
  added: (id: string) => `Added ${id}. It receives nothing until you approve it: Approve… below.`,
  approved: (id: string) => `${id} receives what you approved, from now on.`,
  removed: (id: string) => `Removed ${id}: it receives nothing more, and what waited for it is cancelled.`,
  kinds: { sse: 'Live on this Mac', webhook: 'Signed webhook' },
  states: {
    active: 'Approved',
    inert: 'Waiting for your approval',
    superseded: 'Replaced',
    streams: 'Receives what a workflow streams to it',
    removed: 'Removed',
  },
  receives: 'Receives',
  inNamespaces: (namespaces: readonly string[]) =>
    namespaces.length === 1 ? `in the namespace ${namespaces[0]}` : `in the namespaces ${namespaces.join(', ')}`,
  content: { none: 'Nothing a sender wrote.', enveloped: 'With what senders wrote, enveloped.' },
  streamsOnly: 'No events of its own: only what a workflow’s stream step sends it.',
  listening: (host: string, port: number) => `Listening at ${host.includes(':') ? `[${host}]` : host}:${port}`,
  portInUse: 'Its port is in use, so it is not listening.',
  notListening: 'Not listening: nothing delivers to it yet.',
  byWebhook: 'Posts each event to its address, signed.',
  backlog: (count: number) => (count === 1 ? '1 event waiting' : `${count} events waiting`),
  lastDelivered: 'last delivered',
  version: (version: number) => `version ${version}`,
  approve: 'Approve…',
  preparing: 'Preparing…',
  accessToken: 'Access token',
  signingSecret: 'Signing secret',
  create: 'Create…',
  rotate: 'Rotate…',
  changeAddress: 'Change its address…',
  remove: 'Remove',
  // Its More menu (owner feedback 2026-10-30): Remove… is asked first.
  more: (id: string) => `More for ${id}`,
  removeMenu: 'Remove…',
  removeTitle: (id: string) => `Remove ${id}?`,
  removeBody: 'It receives nothing more, and what waited for it is cancelled. Using it again needs your approval.',
} as const;

/** Each subscriber's versions, newest first, by its id: the subscriber is its newest version that is not removed. */
function bySubscriber(entries: readonly SubscriberEntryV2[]): { id: string; versions: SubscriberEntryV2[] }[] {
  const groups = new Map<string, SubscriberEntryV2[]>();
  for (const entry of entries) groups.set(entry.subscriberId, [...(groups.get(entry.subscriberId) ?? []), entry]);
  return [...groups.entries()]
    .map(([id, versions]) => ({ id, versions: [...versions].sort((a, b) => b.version - a.version) }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * Where a subscriber's card says it is: its workspace, `null` for none, or `undefined` for no mark. A subscriber is in the
 * workspace it was placed in, the same for each of its versions; a service before 0.37 doesn't say, and one removed has
 * left its workspace.
 */
type Placed = Pick<TenantViewV1, 'word' | 'label'> | null | undefined;

function placedOf(versions: readonly SubscriberEntryV2[], tenants: readonly TenantViewV1[]): Placed {
  const said = versions.find((entry) => entry.tenant !== undefined)?.tenant;
  if (said === undefined) return undefined;
  if (said === null) return versions.some((entry) => entry.revokedAt === null) ? null : undefined;
  return tenants.find((tenant) => tenant.word === said) ?? { word: said, label: said };
}

function stateOf(entry: SubscriberEntryV2): { words: string; tone: 'ok' | 'warn' | 'neutral' } {
  if (entry.revokedAt !== null) return { words: SUBSCRIBERS_COPY.states.removed, tone: 'neutral' };
  if (entry.events === null) return { words: SUBSCRIBERS_COPY.states.streams, tone: 'neutral' };
  if (entry.state === 'active') return { words: SUBSCRIBERS_COPY.states.active, tone: 'ok' };
  if (entry.state === 'superseded') return { words: SUBSCRIBERS_COPY.states.superseded, tone: 'neutral' };
  return { words: SUBSCRIBERS_COPY.states.inert, tone: 'warn' };
}

function whereWords(entry: SubscriberEntryV2): string {
  if (entry.kind === 'webhook') return SUBSCRIBERS_COPY.byWebhook;
  if (entry.listening !== null) return SUBSCRIBERS_COPY.listening(entry.listening.host, entry.listening.port);
  return entry.listenError === 'PORT_IN_USE' ? SUBSCRIBERS_COPY.portInUse : SUBSCRIBERS_COPY.notListening;
}

/**
 * Which secret sheet is open over a subscriber's page: its access token or signing secret, made or replaced, for the
 * version that owns the slot; or its secret address, set into the version after its newest.
 */
type SecretOpen =
  | { readonly secret: 'token' | 'signing-secret'; readonly action: SecretAction; readonly version: number }
  | { readonly secret: 'address'; readonly version: number; readonly newVersion: number };

/** The one secret a subscriber has a row for: a live one's access token, a webhook's signing secret. */
function secretOf(entry: SubscriberEntryV2): { secret: 'token' | 'signing-secret'; label: string } {
  return entry.kind === 'sse'
    ? { secret: 'token', label: SUBSCRIBERS_COPY.accessToken }
    : { secret: 'signing-secret', label: SUBSCRIBERS_COPY.signingSecret };
}

/** A subscriber's mark: a screen for one on this Mac, a globe for one elsewhere. */
function KindMark({ kind }: { kind: SubscriberEntryV2['kind'] }) {
  const Icon = kind === 'sse' ? Monitor : Globe;
  return (
    <span
      aria-hidden="true"
      className="flex size-8 shrink-0 items-center justify-center rounded-control bg-surface-3 text-fg-muted"
    >
      <Icon className="size-icon-md" />
    </span>
  );
}

/** Where it is, in the list's quiet line: On this Mac · port 4801, or the host it posts to. */
function whereShort(entry: SubscriberEntryV2): string {
  if (entry.kind === 'sse')
    return entry.listening === null
      ? SUBSCRIBERS_COPY.onThisMac
      : `${SUBSCRIBERS_COPY.onThisMac} · ${SUBSCRIBERS_COPY.port(entry.listening.port)}`;
  const url = entry.address?.url;
  if (url == null) return SUBSCRIBERS_COPY.elsewhere;
  try {
    return new URL(url).host;
  } catch {
    return SUBSCRIBERS_COPY.elsewhere;
  }
}

const PARTS = ['about', 'secrets'] as const;

/**
 * One subscriber's page, beside the list (screens rework design L1, L3; board `workspace-settings.html` Event
 * subscribers): its mark and name, what it is and how it stands on the quiet line, Approve… first where it waits and ⋯;
 * About — what it gets and where it goes — and Secrets, each made at a terminal as before.
 */
function SubscriberPage({
  id,
  versions,
  workspace,
  onApprove,
  onRemoved,
  onChanged,
}: {
  id: string;
  versions: SubscriberEntryV2[];
  /** In All, the workspace it is in, or null for none; nothing to say in its own workspace's view. */
  workspace: Placed;
  onApprove: (entry: SubscriberEntryV2) => Promise<void>;
  onRemoved: (id: string) => Promise<void>;
  /** Once a secret is made or an address kept: the list is read again (an address makes a new version). */
  onChanged: () => Promise<void>;
}) {
  const bridge = useBridge();
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [sheet, setSheet] = useState<SecretOpen | null>(null);
  const [part, setPart] = useState<(typeof PARTS)[number]>('about');
  const live = versions.filter((entry) => entry.revokedAt === null);
  const entry = live[0] ?? (versions[0] as SubscriberEntryV2);
  const removed = live.length === 0;
  const state = stateOf(entry);
  const canApprove = !removed && entry.events !== null && entry.state === 'inert';
  const openable = isSubscriberId(id);
  const own = secretOf(entry);
  // The newest version of any state: a new address goes into the one after it.
  const newest = Math.max(...versions.map((each) => each.version));

  const remove = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const result = await bridge.cli({ kind: 'eventsSubscriberRemove', subscriberId: id });
      if (result.status === 'ok') await onRemoved(id);
      else setProblem(result.status === 'failed' ? result.message : SUBSCRIBERS_COPY.unreadable);
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const approve = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await onApprove(entry);
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label={`Subscriber ${id}`} data-subscriber={id} className="flex min-w-0 flex-col gap-(--cue-space-4)">
      <DetailHeader
        mark={<KindMark kind={entry.kind} />}
        title={<UntrustedText text={id} />}
        meta={<span data-slot="subscriber-kind">{SUBSCRIBERS_COPY.kinds[entry.kind]}</span>}
        facts={[
          workspace === undefined ? null : (
            <span key="workspace" data-slot="subscriber-workspace">
              <UntrustedText
                text={
                  workspace === null ? SUBSCRIBERS_COPY.inNoWorkspace : SUBSCRIBERS_COPY.inWorkspace(workspace.label)
                }
              />
            </span>
          ),
          SUBSCRIBERS_COPY.version(entry.version),
        ]}
        status={
          <span data-slot="subscriber-state">
            <StatusMark tone={state.tone}>{state.words}</StatusMark>
          </span>
        }
        actions={
          removed || !openable ? null : (
            <>
              {canApprove ? (
                <Button size="sm" variant="primary" loading={busy} onClick={() => void approve()}>
                  {SUBSCRIBERS_COPY.approve}
                </Button>
              ) : null}
              <RowMenu
                always
                label={SUBSCRIBERS_COPY.more(id)}
                items={[
                  // A webhook's secret address goes into a new version, after its newest (W29).
                  ...(entry.kind === 'webhook'
                    ? [
                        {
                          label: SUBSCRIBERS_COPY.changeAddress,
                          disabled: busy,
                          onSelect: () => setSheet({ secret: 'address', version: newest, newVersion: newest + 1 }),
                        },
                      ]
                    : []),
                  {
                    label: SUBSCRIBERS_COPY.removeMenu,
                    danger: true,
                    disabled: busy,
                    onSelect: () => setConfirming(true),
                  },
                ]}
              />
            </>
          )
        }
      />
      <AlertDialog.Root open={confirming} onOpenChange={setConfirming}>
        <AlertDialog.Content>
          <AlertDialog.Title>{SUBSCRIBERS_COPY.removeTitle(id)}</AlertDialog.Title>
          <AlertDialog.Description>{SUBSCRIBERS_COPY.removeBody}</AlertDialog.Description>
          <AlertDialog.Footer>
            <AlertDialog.Cancel>{COPY.cancel}</AlertDialog.Cancel>
            <AlertDialog.Action tone="danger" onClick={() => void remove()}>
              {SUBSCRIBERS_COPY.remove}
            </AlertDialog.Action>
          </AlertDialog.Footer>
        </AlertDialog.Content>
      </AlertDialog.Root>
      <Tabs.Root swipe value={part} onValueChange={(value) => setPart(value as (typeof PARTS)[number])}>
        <Tabs.List aria-label={SUBSCRIBERS_COPY.partsOf(id)}>
          <Tabs.Tab value="about">{SUBSCRIBERS_COPY.about}</Tabs.Tab>
          {removed || !openable ? null : <Tabs.Tab value="secrets">{SUBSCRIBERS_COPY.secrets}</Tabs.Tab>}
          <Tabs.Indicator />
        </Tabs.List>
        <Tabs.Panel value="about" keepMounted className="pt-(--cue-space-4)">
          <div className="flex flex-col gap-(--cue-space-5)">
            <section aria-label={SUBSCRIBERS_COPY.gets} className="flex flex-col gap-(--cue-space-2)">
              <h3 className="m-0 font-semibold text-(length:--cue-text-ui) text-fg">{SUBSCRIBERS_COPY.gets}</h3>
              <div data-slot="subscriber-receives" className="flex flex-col gap-(--cue-space-1)">
                {entry.events === null ? (
                  <p className="m-0 text-fg-muted">{SUBSCRIBERS_COPY.streamsOnly}</p>
                ) : (
                  <>
                    <ul className="m-0 flex list-none flex-col p-0">
                      {entry.events.patterns.map((pattern) => (
                        <li
                          key={pattern}
                          className="border-border border-t py-(--cue-space-2) font-mono text-fg first:border-t-0"
                        >
                          <UntrustedText text={pattern} />
                        </li>
                      ))}
                    </ul>
                    <p className="m-0 text-(length:--cue-text-ui) text-fg-muted">
                      <UntrustedText text={SUBSCRIBERS_COPY.inNamespaces(entry.events.namespaces)} />
                      {' · '}
                      {SUBSCRIBERS_COPY.content[entry.events.content]}
                    </p>
                  </>
                )}
              </div>
            </section>
            <section aria-label={SUBSCRIBERS_COPY.goes} className="flex flex-col gap-(--cue-space-2)">
              <h3 className="m-0 font-semibold text-(length:--cue-text-ui) text-fg">{SUBSCRIBERS_COPY.goes}</h3>
              <Facts>
                <Fact name={entry.kind === 'sse' ? SUBSCRIBERS_COPY.listensOn : SUBSCRIBERS_COPY.sendsTo}>
                  <span data-slot="subscriber-where">
                    {entry.kind === 'webhook' && entry.address?.url != null ? (
                      <UntrustedText text={entry.address.url} />
                    ) : (
                      whereWords(entry)
                    )}
                  </span>
                </Fact>
                <Fact name={SUBSCRIBERS_COPY.waiting}>
                  <span data-slot="subscriber-backlog">{SUBSCRIBERS_COPY.backlog(entry.backlog)}</span>
                </Fact>
                <Fact name={SUBSCRIBERS_COPY.lastDelivery}>
                  {entry.lastDeliveredAt === null ? SUBSCRIBERS_COPY.noneYet : <Short at={entry.lastDeliveredAt} />}
                </Fact>
              </Facts>
            </section>
          </div>
        </Tabs.Panel>
        {removed || !openable ? null : (
          <Tabs.Panel value="secrets" keepMounted className="pt-(--cue-space-4)">
            <ul className="m-0 flex list-none flex-col p-0" aria-label={SUBSCRIBERS_COPY.secrets}>
              <li
                data-secret-row={own.secret}
                className="flex min-w-0 items-center gap-(--cue-space-2) border-border border-t py-(--cue-space-2) first:border-t-0"
              >
                <span className="min-w-0 flex-1 text-fg">{own.label}</span>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => setSheet({ secret: own.secret, action: 'create', version: entry.version })}
                >
                  {SUBSCRIBERS_COPY.create}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setSheet({ secret: own.secret, action: 'rotate', version: entry.version })}
                >
                  {SUBSCRIBERS_COPY.rotate}
                </Button>
              </li>
            </ul>
          </Tabs.Panel>
        )}
      </Tabs.Root>
      {problem === null ? null : <Problem message={problem} />}
      {sheet === null ? null : (
        <EventSecretSheet
          secret={sheet.secret}
          action={sheet.secret === 'address' ? undefined : sheet.action}
          owner={{ kind: 'subscriber', id, version: sheet.version }}
          newVersion={sheet.secret === 'address' ? sheet.newVersion : undefined}
          name={id}
          open
          onClose={() => setSheet(null)}
          onDone={() => void onChanged()}
        />
      )}
    </section>
  );
}

function Subscribers() {
  const bridge = useBridge();
  const call = useCall<unknown>({ kind: 'eventsSubscribersList' });
  useReloadOnServiceTurn(call.reload);
  const [adding, setAdding] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [review, setReview] = useState<PreparedSubscription | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  // The subscriber + Add just made, whose subscription the person is approving: its token or signing secret comes next.
  const [fromAdd, setFromAdd] = useState<{ readonly id: string; readonly kind: 'sse' | 'webhook' } | null>(null);
  const [firstSecret, setFirstSecret] = useState<{
    readonly id: string;
    readonly secret: 'token' | 'signing-secret';
    readonly version: number;
  } | null>(null);
  const sideBySide = useListSlot() !== undefined;
  const subscribers = useMemo(():
    | { state: 'loading' }
    | { state: 'error'; message: string }
    | { state: 'ready'; value: SubscriberEntryV2[] } => {
    // None, under the screen's banner, when the event service isn't running (0.37 test round 3, spec §5.3).
    const result = loadedEmptyWhenDown(call.result, []);
    if (result.state === 'loading') return { state: 'loading' };
    if (result.state === 'error') return { state: 'error', message: result.message };
    try {
      return { state: 'ready', value: readSubscribers(result.value) };
    } catch {
      return { state: 'error', message: SUBSCRIBERS_COPY.unreadable };
    }
  }, [call.result]);
  const groups = subscribers.state === 'ready' ? bySubscriber(subscribers.value) : [];
  // One filter (design 2026-11-06-workspaces §12), on each subscriber's own workspace: a workspace shows its own, and All
  // every one, each marked with where it is. Before workspaces, every one, unmarked.
  const { view, tenants, supported } = useTenantView();
  const byWorkspace = supported && tenants.length > 0;
  const shown = groups
    .map((group) => ({ ...group, placed: byWorkspace ? placedOf(group.versions, tenants) : undefined }))
    .filter((group) => !byWorkspace || view.kind === 'all' || group.placed?.word === view.word);
  // Beside the list, the first is open until another is picked; one at a time, the list until one is.
  const open = shown.find((group) => group.id === chosen) ?? (sideBySide ? shown[0] : undefined) ?? null;

  const approve = async (entry: SubscriberEntryV2) => {
    setProblem(null);
    setSaid(null);
    const prepared = await prepareSubscription(bridge, entry.subscriberId, entry.version);
    if (prepared.ok) setReview(prepared.prepared);
    else setProblem(prepared.problem);
  };

  // A + icon as Discover's, its name on hover (the owner, 2026-11-23: no filled button on a head).
  const add = <ListIconButton label={SUBSCRIBERS_COPY.add} icon={Plus} onClick={() => setAdding(true)} />;

  return (
    <section aria-label="Subscribers" className="flex min-w-0 flex-col gap-(--cue-space-4)">
      {said === null ? null : (
        <p role="status" className="m-0 text-ok">
          <UntrustedText text={said} />
        </p>
      )}
      {problem === null ? null : <Problem message={problem} />}
      {subscribers.state === 'loading' ? (
        <RowsSkeleton rows={3} />
      ) : subscribers.state === 'error' ? (
        <PageError title={subscribers.message} onRetry={() => void call.reload()} />
      ) : (
        <ListDetail
          label={SUBSCRIBERS_COPY.title}
          title={SUBSCRIBERS_COPY.title}
          titleActions={add}
          onBack={() => setChosen(null)}
          placeholder={<NothingOpen title={SUBSCRIBERS_COPY.choose} />}
          empty={
            shown.length === 0 ? (
              <PageEmpty
                icon={Radio}
                title={byWorkspace && view.kind === 'one' ? SUBSCRIBERS_COPY.emptyHere : SUBSCRIBERS_COPY.empty}
                actions={
                  <Button size="sm" variant="primary" onClick={() => setAdding(true)}>
                    {SUBSCRIBERS_COPY.add}
                  </Button>
                }
              />
            ) : undefined
          }
          detail={
            open === null ? null : (
              <SubscriberPage
                key={open.id}
                id={open.id}
                versions={open.versions}
                workspace={view.kind === 'all' ? open.placed : undefined}
                onApprove={approve}
                onRemoved={async (id) => {
                  setSaid(SUBSCRIBERS_COPY.removed(id));
                  setChosen(null);
                  await call.reload();
                }}
                onChanged={call.reload}
              />
            )
          }
        >
          <ListItems label={SUBSCRIBERS_COPY.title}>
            {shown.map((group) => {
              const entry = group.versions.find((each) => each.revokedAt === null) ?? group.versions[0];
              if (entry === undefined) return null;
              const state = stateOf(entry);
              return (
                <ListItem
                  key={group.id}
                  current={open?.id === group.id}
                  onOpen={() => setChosen(group.id)}
                  item={{ 'data-subscriber-row': group.id }}
                >
                  <span className="flex min-w-0 items-center gap-(--cue-space-3)">
                    <KindMark kind={entry.kind} />
                    <span className="min-w-0 flex-1">
                      <RowLines
                        title={<UntrustedText text={group.id} />}
                        meta={<UntrustedText text={whereShort(entry)} />}
                        status={<StatusMark tone={state.tone}>{state.words}</StatusMark>}
                      />
                    </span>
                  </span>
                </ListItem>
              );
            })}
          </ListItems>
        </ListDetail>
      )}
      {adding ? (
        <AddSubscriber
          taken={new Set(groups.map((group) => group.id))}
          onClose={() => setAdding(false)}
          onAdded={async (id) => {
            setChosen(id);
            await call.reload();
          }}
          onApprove={async (id, kind) => {
            setAdding(false);
            setFromAdd({ id, kind });
            const group = bySubscriber(subscribers.state === 'ready' ? subscribers.value : []).find(
              (each) => each.id === id,
            );
            const entry = group?.versions[0];
            setProblem(null);
            const prepared = await prepareSubscription(bridge, id, entry?.version ?? 1);
            if (prepared.ok) setReview(prepared.prepared);
            else setProblem(prepared.problem);
          }}
        />
      ) : null}
      {review === null ? null : (
        <SubscriptionReview
          prepared={review}
          onApproved={() => {
            setSaid(SUBSCRIBERS_COPY.approved(review.subscriberId));
            setReview(null);
            // The Add journey's last step (board `workspace-settings.html`): once approved, its token or signing secret.
            if (fromAdd?.id === review.subscriberId)
              setFirstSecret({
                id: review.subscriberId,
                secret: fromAdd.kind === 'webhook' ? 'signing-secret' : 'token',
                version: review.version,
              });
            setFromAdd(null);
            void call.reload();
          }}
          onClosed={(closed) => {
            setReview(null);
            setFromAdd(null);
            if (closed !== null) setProblem(closed);
          }}
          onDone={() => {
            setReview(null);
            setFromAdd(null);
            void call.reload();
          }}
        />
      )}
      {firstSecret === null ? null : (
        <EventSecretSheet
          secret={firstSecret.secret}
          action="create"
          owner={{ kind: 'subscriber', id: firstSecret.id, version: firstSecret.version }}
          name={firstSecret.id}
          open
          onClose={() => setFirstSecret(null)}
          onDone={() => void call.reload()}
        />
      )}
    </section>
  );
}

/**
 * The event subscribers as a part of the workspace's settings (screens rework design 2026-11-16, §4: they were Deliveries'
 * Who gets events): a list beside the subscriber, each in its workspace, so the list is the one the switcher shows, and
 * every workspace's in All. From 0.36.0: an older event service has subscribers without events, managed at its terminal,
 * and says so. Nothing shows while the event service's version is being read.
 */
export function SubscribersHere() {
  return (
    <section aria-label={SUBSCRIBERS_COPY.title} className="flex min-w-0 flex-col gap-(--cue-space-3)">
      <SubscribersTab />
    </section>
  );
}

export function SubscribersTab() {
  const { eventsVersion } = useAppData();
  if (eventsVersion === 'absent' || eventsVersion.state === 'loading') return null;
  if (eventsVersion.state === 'error')
    return (
      <>
        <PartHeading title={SUBSCRIBERS_COPY.title} />
        <Problem message={eventsVersion.message} />
      </>
    );
  if (!supports(eventsVersion.value, 'workflows'))
    return (
      <>
        <PartHeading title={SUBSCRIBERS_COPY.title} />
        <NeedsNewerCli feature="workflows" installed={eventsVersion.value} />
      </>
    );
  return <Subscribers />;
}
