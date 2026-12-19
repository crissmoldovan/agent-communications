/**
 * One connection's page (screens rework design 2026-11-16, board `tools.html` A connection, ⋯ menu, Parts): its name
 * with See its activity and ⋯ (Rename…, Replace key…, Back to separate entries…, Remove…) on its row, one quiet line of
 * its app, where it is and how it stands (L3), then Overview · Parts and accounts:
 *
 * - Overview: the one problem that waits on the person first, with its fix (an older Agent Comms, Update…; an old key,
 *   Replace key…; an entry gone from its app's settings, Remove…); what runs for it now, a row a part (`connection
 *   show`); and its use — when it was last used, its key, when it was added.
 * - Parts and accounts: live switches. Taking something away applies at once; giving more is prepared and shows the
 *   one approve card in place, under the part, approved in the app (in Terminal where nothing attests the app).
 *
 * Every change goes the way the app already sends it for connections; nothing about how it is approved changes. The
 * test build only shows.
 */
import { AlertDialog, Button, Dialog, Field, FieldLabel, Input } from '@cueplusplus/ui';
import { type ReactNode, useId, useMemo, useState } from 'react';
import { DetailHeader, DetailTabs, type MarkTone } from '../../components/ListItems.tsx';
import { LoadingLine } from '../../components/Loading.tsx';
import { RowMenu, SEPARATOR } from '../../components/RowMenu.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { COPY } from '../../copy.ts';
import { useCall } from '../../hooks/use-call.ts';
import { type ChangeOutcome, useChange } from '../../hooks/use-change.ts';
import { useReloadOnReturn } from '../../hooks/use-reload-on-return.ts';
import type { ConnectionPartRequest } from '../../ipc.ts';
import { shownFolder } from '../../lanes.ts';
import {
  type AccountChoice,
  accountsOf,
  appName,
  appNameAtStart,
  type ConnectionView,
  grantsFor,
  nameOf,
  nameProblem,
  type PartChoice,
  type PartSettings,
  partName,
  partsNow,
  partsRequest,
  readChanged,
  readRemoved,
  readReplaced,
  readShownConnection,
  readUndone,
  type Snippets as SnippetSet,
  statusAwaitsRunning,
} from '../../mcp-connections.ts';
import { useShellNavigate } from '../../navigation.tsx';
import type { ProjectV1 } from '../../workflows/types.ts';
import { NeedsCard, Row, RowState, SaidLine, Section, ShortAgo } from '../agents-parts.tsx';
import { MCP_COPY, ONE_COPY } from './copy.ts';
import { PartsEditor } from './PartsEditor.tsx';
import { PreparedDialog, WaitingCard } from './Prepared.tsx';
import { rowMeta, standingOf } from './rows.ts';
import { Snippets } from './Snippets.tsx';

type Waiting = Extract<ChangeOutcome, { state: 'needsTerminal' }>;

/** What the last act on the page came to. */
type Said = { readonly ok: boolean; readonly text: ReactNode } | null;

/** A change of parts waiting for the person's yes: what was asked, which part it was for, and what it adds. */
interface PartsWaiting {
  readonly outcome: Waiting;
  readonly parts: ConnectionPartRequest[];
  readonly server: string;
  readonly grants: string[];
}

/** The tone of a running part's state. */
const PART_TONE: Readonly<Record<string, MarkTone>> = {
  running: 'ok',
  starting: 'warn',
  restarting: 'warn',
  stopped: 'neutral',
};

/** A day, short: "2 Nov". */
const day = (at: string): string => new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

export function ConnectionPage({
  view,
  choices,
  accounts,
  home,
  projects,
  older,
  latest,
  approveHere,
  readOnly,
  partAsked,
  onGone,
  onChanged,
  onUpdate,
}: {
  view: ConnectionView;
  choices: readonly PartChoice[];
  accounts: readonly AccountChoice[];
  home: string | null;
  projects: readonly ProjectV1[];
  /** The version its entry starts, where it is behind; null otherwise. */
  older: string | null;
  /** What this Mac has, to say beside an older one. */
  latest: string | null;
  approveHere: boolean;
  readOnly: boolean;
  /** The part a link asked for: Parts and accounts, or Overview. */
  partAsked?: string | undefined;
  /** It is no longer here: back to the list, which says what happened. */
  onGone: (said: string) => void;
  onChanged: () => Promise<void>;
  /** Update…: the update's own dialog. */
  onUpdate: () => void;
}) {
  const titleId = useId();
  const change = useChange();
  const navigate = useShellNavigate();
  const shown = useCall<unknown>({ kind: 'connectionShow', connectionId: view.id });
  useReloadOnReturn(shown.reload);
  const read = useMemo(
    () => (shown.result.state === 'ready' ? readShownConnection(shown.result.value) : null),
    [shown.result],
  );
  const running = shown.result.state === 'ready' ? read?.running : undefined;
  // Today's calls through it (board `tools.html`: "25 min ago · 14 calls today"), when there were any.
  const calls = read?.callsToday ?? null;
  const [tab, setTab] = useState<'overview' | 'parts'>(() => (partAsked === 'parts' ? 'parts' : 'overview'));
  const [said, setSaid] = useState<Said>(null);
  const [asking, setAsking] = useState<'rename' | 'key' | 'remove' | 'undo' | null>(null);
  const [busy, setBusy] = useState(false);
  const [partsWaiting, setPartsWaiting] = useState<PartsWaiting | null>(null);
  const [removeWaiting, setRemoveWaiting] = useState<Waiting | null>(null);
  // A Manual connection's new snippet, with its key in it: held only while it is shown, and let go at Done.
  const [snippets, setSnippets] = useState<SnippetSet | null>(null);

  const name = nameOf(view);
  const app = appName(view.app);
  const App = appNameAtStart(view.app);
  const manual = view.app === 'manual';
  const file = view.entry?.path ? shownFolder(view.entry.path, home) : `${app}’s settings`;
  const standing = standingOf(view, home, older, running);
  // Until `connection show` says what runs for it now, a status that hangs on it is not known: a placeholder.
  const standingOut = shown.result.state === 'loading' && statusAwaitsRunning(view) && older === null;
  const settings: PartSettings = partsNow(choices, view);
  const changeable = !readOnly && view.readable;
  const reload = async () => {
    await Promise.all([onChanged(), shown.reload()]);
  };
  const refuse = (text: string, hint: string | null = null) =>
    setSaid({ ok: false, text: <UntrustedText text={[text, hint].filter(Boolean).join(' ')} /> });

  const gone = (data: unknown) => {
    const { kept } = readRemoved(data);
    onGone(
      [
        MCP_COPY.removedSaid(name, manual ? 'the app' : app, manual),
        ...kept.map((each) => ONE_COPY.keptEntry(each.name, each.path, each.reason)),
      ].join(' '),
    );
  };

  const remove = async () => {
    setBusy(true);
    const outcome = await change.run({ kind: 'connectionRemove', connectionId: view.id });
    setBusy(false);
    setAsking(null);
    if (outcome.state === 'needsTerminal') {
      // Its entry shadows a wider one: core prepared it, and the person approves it as a loosening.
      setRemoveWaiting(outcome);
      return;
    }
    if (outcome.state !== 'applied') return refuse(ONE_COPY.notRemoved(outcome.message), outcome.hint);
    gone(outcome.data);
  };

  const replaceKey = async () => {
    setBusy(true);
    const outcome = await change.run({ kind: 'connectionKeyReplace', connectionId: view.id });
    setBusy(false);
    setAsking(null);
    if (outcome.state !== 'applied')
      return refuse(
        ONE_COPY.notReplaced(outcome.state === 'failed' ? outcome.message : 'it asked for an approval'),
        outcome.state === 'failed' ? outcome.hint : null,
      );
    const replaced = readReplaced(outcome.data);
    if (manual) {
      setSnippets(replaced.snippets);
      setSaid({ ok: true, text: ONE_COPY.replaced });
    } else if (replaced.connection?.entry?.keyMatches === false) {
      refuse(ONE_COPY.replaced, replaced.next);
    } else {
      setSaid({ ok: true, text: ONE_COPY.replacedKnown(app) });
    }
    await reload();
  };

  /** Every part after one change: sent at once, as the board applies each switch. */
  const changeParts = async (server: string, next: PartSettings[string]) => {
    const parts = partsRequest(choices, { ...settings, [server]: next });
    if (parts.length === 0) return refuse(ONE_COPY.needOnePart);
    setSaid(null);
    setBusy(true);
    const outcome = await change.run({ kind: 'connectionChange', connectionId: view.id, parts });
    setBusy(false);
    if (outcome.state === 'applied') {
      const { appliedAtOnce } = readChanged(outcome.data);
      setSaid({
        ok: true,
        text: appliedAtOnce.length === 0 ? ONE_COPY.alreadySo : ONE_COPY.partsAtOnce(appliedAtOnce.join('; '), app),
      });
      await reload();
      return;
    }
    if (outcome.state === 'needsTerminal') {
      setPartsWaiting({
        outcome,
        parts,
        server,
        grants: grantsFor(reachingMore(view, parts), (each) => accountsOf(each, accounts)),
      });
      // Core takes away at once what the change narrows, before it asks for the rest: read again.
      await reload();
      return;
    }
    refuse(ONE_COPY.partsNotChanged(outcome.message), outcome.hint);
  };

  const menu = changeable ? (
    <RowMenu
      always
      label={ONE_COPY.more(name)}
      items={[
        { label: ONE_COPY.rename, onSelect: () => setAsking('rename') },
        { label: ONE_COPY.replace, onSelect: () => setAsking('key') },
        ...(manual ? [] : [{ label: ONE_COPY.undo, onSelect: () => setAsking('undo') }]),
        SEPARATOR,
        { label: ONE_COPY.remove, danger: true, onSelect: () => setAsking('remove') },
      ]}
    />
  ) : null;

  const problem = problemOf(view, standing.word, older, latest);
  const partsCard = (server: string) =>
    partsWaiting === null || partsWaiting.server !== server ? null : (
      <div className="pb-(--cue-space-3)">
        <WaitingCard
          waiting={partsWaiting.outcome}
          words={{
            what: view.parts.some((part) => part.server === server)
              ? ONE_COPY.partsMore(name)
              : ONE_COPY.partsWhat(name, partName(server, choices.find((each) => each.server === server)?.name)),
            could: { lead: `Agents in ${name} could then:`, lines: partsWaiting.grants },
          }}
          approveHere={approveHere}
          approveCall={(approvalId) => ({
            kind: 'connectionChange',
            connectionId: view.id,
            parts: partsWaiting.parts,
            appApproval: approvalId,
          })}
          failed={ONE_COPY.partsNotChanged}
          onApproved={() => {
            setPartsWaiting(null);
            setSaid({ ok: true, text: ONE_COPY.partsApproved(name, app) });
            void reload();
          }}
          onVoid={() => {
            const asked = partsWaiting;
            setPartsWaiting(null);
            void change.run({ kind: 'connectionChange', connectionId: view.id, parts: asked.parts }).then((outcome) => {
              if (outcome.state === 'needsTerminal') {
                setPartsWaiting({ ...asked, outcome });
                setSaid({ ok: true, text: MCP_COPY.prepareAgain });
              } else if (outcome.state === 'failed') refuse(ONE_COPY.partsNotChanged(outcome.message), outcome.hint);
              else void reload();
            });
          }}
          onCancelled={() => {
            setPartsWaiting(null);
            setSaid({ ok: true, text: MCP_COPY.cancelled });
          }}
          onTerminal={() => {
            setPartsWaiting(null);
            setSaid({ ok: true, text: MCP_COPY.inTerminal });
          }}
          onRefused={() => void reload()}
        />
      </div>
    );

  return (
    <section
      aria-labelledby={titleId}
      data-slot="connection-page"
      data-connection={view.id}
      className="flex w-full min-w-0 max-w-(--cue-measure-wide) flex-col gap-(--cue-space-4)"
    >
      <DetailHeader
        titleId={titleId}
        title={<UntrustedText text={name} />}
        meta={<UntrustedText text={rowMeta(view, home, projects)} />}
        state={standingOut ? undefined : { tone: STANDING_TONE[standing.tone], words: standing.word }}
        status={standingOut ? <LoadingLine /> : null}
        actions={
          <>
            {navigate === null ? null : (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => navigate({ screen: 'activity', connection: view.id })}
              >
                {ONE_COPY.seeActivity}
              </Button>
            )}
            {menu}
          </>
        }
      />
      <DetailTabs
        label={ONE_COPY.tabsLabel}
        tabs={[
          { id: 'overview', name: ONE_COPY.overview },
          { id: 'parts', name: ONE_COPY.parts },
        ]}
        current={tab}
        onPick={(id) => setTab(id === 'parts' ? 'parts' : 'overview')}
      />
      <SaidLine said={said} />
      {snippets === null ? null : (
        <Dialog.Root open onOpenChange={(open: boolean) => (open ? undefined : setSnippets(null))}>
          <Dialog.Content width="md" closeLabel={MCP_COPY.close}>
            <Dialog.Title>{ONE_COPY.newSnippet}</Dialog.Title>
            <div className="flex flex-col gap-(--cue-space-3)">
              <Snippets snippets={snippets} />
              <p className="m-0 text-(length:--cue-text-ui) text-fg-muted">{ONE_COPY.newSnippetNote}</p>
              <div className="flex justify-end">
                <Button variant="primary" onClick={() => setSnippets(null)}>
                  {MCP_COPY.done}
                </Button>
              </div>
            </div>
          </Dialog.Content>
        </Dialog.Root>
      )}
      {tab === 'overview' ? (
        <div className="flex min-w-0 flex-col gap-(--cue-space-5)">
          {problem === null || standingOut ? null : (
            <NeedsCard
              title={problem.title}
              line={problem.line === null ? undefined : <UntrustedText text={problem.line} />}
              actions={
                !changeable && problem.fix !== 'update' ? null : problem.fix === 'update' ? (
                  <Button size="sm" variant="primary" disabled={readOnly} onClick={onUpdate}>
                    {MCP_COPY.update}
                  </Button>
                ) : problem.fix === 'key' ? (
                  <Button size="sm" variant="primary" onClick={() => setAsking('key')}>
                    {ONE_COPY.replace}
                  </Button>
                ) : problem.fix === 'remove' ? (
                  <Button size="sm" variant="primary" onClick={() => setAsking('remove')}>
                    {ONE_COPY.remove}
                  </Button>
                ) : null
              }
            />
          )}
          <Section title={ONE_COPY.running} slot="connection-running">
            {running === undefined ? (
              shown.result.state === 'error' ? (
                <Row muted>{ONE_COPY.notShown}</Row>
              ) : (
                <Row>
                  <LoadingLine wide />
                </Row>
              )
            ) : running.length === 0 ? (
              <Row muted>{ONE_COPY.notRunning}</Row>
            ) : (
              running.flatMap((gateway) =>
                gateway.parts.map((part) => {
                  const account = view.parts.find((each) => each.server === part.server)?.account ?? null;
                  return (
                    <Row
                      key={`${gateway.pid}:${part.server}`}
                      slot="running-part"
                      term={partName(part.server, part.label)}
                      muted={account === null}
                      end={
                        <span title={part.why ?? undefined}>
                          <RowState
                            tone={PART_TONE[part.state] ?? 'neutral'}
                            words={ONE_COPY.partState[part.state] ?? part.state}
                          />
                        </span>
                      }
                    >
                      {account === null ? '—' : <UntrustedText text={account} />}
                    </Row>
                  );
                }),
              )
            )}
          </Section>
          <Section title={ONE_COPY.use} slot="connection-use">
            <Row
              term={ONE_COPY.lastUsed}
              end={
                navigate === null ? null : (
                  <button
                    type="button"
                    onClick={() => navigate({ screen: 'activity', connection: view.id })}
                    className="cursor-pointer border-0 bg-transparent p-0 font-medium text-(length:--cue-text-ui) text-accent hover:underline"
                  >
                    {`${ONE_COPY.seeActivityLink} ›`}
                  </button>
                )
              }
            >
              {view.lastUsed === null && (calls === null || calls === 0) ? (
                MCP_COPY.notUsed
              ) : (
                <span data-slot="connection-used">
                  {view.lastUsed === null ? null : <ShortAgo at={view.lastUsed} />}
                  {view.lastUsed !== null && calls !== null && calls > 0 ? ' · ' : null}
                  {calls !== null && calls > 0 ? (
                    <span data-slot="calls-today">{ONE_COPY.callsToday(calls)}</span>
                  ) : null}
                </span>
              )}
            </Row>
            {view.key.issuedAt === null ? null : (
              <Row term={ONE_COPY.key}>{ONE_COPY.issued(day(view.key.issuedAt))}</Row>
            )}
            {view.createdAt === null ? null : <Row term={ONE_COPY.addedOn}>{day(view.createdAt)}</Row>}
          </Section>
        </div>
      ) : (
        <PartsEditor
          choices={choices}
          accounts={accounts}
          settings={settings}
          disabled={!changeable || busy || partsWaiting !== null}
          onChange={(server, setting) => void changeParts(server, setting)}
          below={partsCard}
        />
      )}

      {asking === 'rename' ? (
        <RenameDialog
          name={name}
          onClose={() => setAsking(null)}
          onRenamed={async (next) => {
            setAsking(null);
            setSaid({ ok: true, text: ONE_COPY.renamed(next) });
            await reload();
          }}
          connectionId={view.id}
        />
      ) : null}
      <AlertDialog.Root open={asking === 'key'} onOpenChange={(open) => setAsking(open ? 'key' : null)}>
        <AlertDialog.Content>
          <AlertDialog.Title>
            <UntrustedText text={ONE_COPY.replaceTitle(name)} />
          </AlertDialog.Title>
          <AlertDialog.Description>
            {manual ? ONE_COPY.replaceManual : <UntrustedText text={ONE_COPY.replaceKnown(app, file)} />}
          </AlertDialog.Description>
          <AlertDialog.Footer>
            <AlertDialog.Cancel>{COPY.cancel}</AlertDialog.Cancel>
            <AlertDialog.Action onClick={() => void replaceKey()}>{ONE_COPY.replaceButton}</AlertDialog.Action>
          </AlertDialog.Footer>
        </AlertDialog.Content>
      </AlertDialog.Root>
      <AlertDialog.Root open={asking === 'remove'} onOpenChange={(open) => setAsking(open ? 'remove' : null)}>
        <AlertDialog.Content>
          <AlertDialog.Title>
            <UntrustedText text={ONE_COPY.removeTitle(name)} />
          </AlertDialog.Title>
          <AlertDialog.Description>
            {manual ? ONE_COPY.removeManual : <UntrustedText text={ONE_COPY.removeKnown(App, file)} />}
          </AlertDialog.Description>
          <AlertDialog.Footer>
            <AlertDialog.Cancel>{COPY.cancel}</AlertDialog.Cancel>
            <AlertDialog.Action tone="danger" onClick={() => void remove()}>
              {ONE_COPY.removeConfirm}
            </AlertDialog.Action>
          </AlertDialog.Footer>
        </AlertDialog.Content>
      </AlertDialog.Root>
      {removeWaiting === null ? null : (
        <Dialog.Root open onOpenChange={(open: boolean) => (open ? undefined : setRemoveWaiting(null))}>
          <Dialog.Content width="md" closeLabel={MCP_COPY.close}>
            <Dialog.Title>
              <UntrustedText text={ONE_COPY.removeTitle(name)} />
            </Dialog.Title>
            <WaitingCard
              waiting={removeWaiting}
              words={{ what: ONE_COPY.removeWhat(name), approveLabel: ONE_COPY.removeConfirm }}
              approveHere={approveHere}
              approveCall={(approvalId) => ({
                kind: 'connectionRemove',
                connectionId: view.id,
                appApproval: approvalId,
              })}
              failed={ONE_COPY.notRemoved}
              onApproved={(data) => {
                setRemoveWaiting(null);
                const { kept } = readRemoved(data);
                onGone(
                  [
                    MCP_COPY.removedApprovedSaid(name, app),
                    ...kept.map((each) => ONE_COPY.keptEntry(each.name, each.path, each.reason)),
                  ].join(' '),
                );
              }}
              onVoid={() => {
                setRemoveWaiting(null);
                void remove();
              }}
              onCancelled={() => {
                setRemoveWaiting(null);
                setSaid({ ok: true, text: MCP_COPY.cancelled });
              }}
              onTerminal={() => {
                setRemoveWaiting(null);
                setSaid({ ok: true, text: MCP_COPY.inTerminal });
              }}
              onRefused={() => void reload()}
            />
          </Dialog.Content>
        </Dialog.Root>
      )}
      {asking === 'undo' ? (
        <PreparedDialog
          title={ONE_COPY.undoTitle}
          prepare={{ kind: 'connectionMigrateUndo', connectionId: view.id }}
          approve={(approvalId) => ({ kind: 'connectionMigrateUndo', connectionId: view.id, appApproval: approvalId })}
          words={{ what: ONE_COPY.undoWhat(name) }}
          approveHere={approveHere}
          failed={ONE_COPY.notUndone}
          onApproved={(data) => {
            setAsking(null);
            onGone(undoneLine(data));
          }}
          onClose={() => setAsking(null)}
        />
      ) : null}
      {busy && asking === null ? <span className="sr-only">{COPY.loading}</span> : null}
    </section>
  );
}

/** A connection's standing, as a mark's tone. */
const STANDING_TONE: Readonly<Record<'ok' | 'warn' | 'danger' | 'idle', MarkTone>> = {
  ok: 'ok',
  warn: 'warn',
  danger: 'danger',
  idle: 'neutral',
};

/** The one problem its Overview shows first, and the fix that goes with it. */
function problemOf(
  view: ConnectionView,
  word: string,
  older: string | null,
  latest: string | null,
): { title: string; line: string | null; fix: 'update' | 'key' | 'remove' | null } | null {
  if (!view.readable) return { title: ONE_COPY.cantRead, line: null, fix: 'remove' };
  if (view.key.revoked) return { title: ONE_COPY.cutOff, line: null, fix: 'remove' };
  if (view.entry?.present === false) return { title: ONE_COPY.notInSettings, line: null, fix: 'remove' };
  if (view.entry?.keyMatches === false) return { title: ONE_COPY.oldKey, line: null, fix: 'key' };
  if (older !== null && word === MCP_COPY.olderVersion)
    return { title: ONE_COPY.older, line: latest === null ? null : ONE_COPY.olderLine(older, latest), fix: 'update' };
  const down = view.parts.find((part) => !part.available && part.why !== null);
  if (down !== undefined)
    return { title: ONE_COPY.partDown(partName(down.server, down.label)), line: down.why, fix: null };
  return null;
}

/** Rename…, in a small dialog: one field, applied at once. */
function RenameDialog({
  connectionId,
  name,
  onClose,
  onRenamed,
}: {
  connectionId: string;
  name: string;
  onClose: () => void;
  onRenamed: (name: string) => Promise<void>;
}) {
  const change = useChange();
  const [draft, setDraft] = useState(name);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const save = async () => {
    const typed = draft.trim();
    const wrong = nameProblem(typed);
    if (wrong !== null) return setProblem(ONE_COPY.notRenamed(wrong));
    if (typed === name) return onClose();
    setBusy(true);
    const outcome = await change.run({ kind: 'connectionRename', connectionId, name: typed });
    setBusy(false);
    if (outcome.state === 'applied') return onRenamed(typed);
    setProblem(
      [
        ONE_COPY.notRenamed(outcome.state === 'failed' ? outcome.message : 'it asked for an approval'),
        outcome.state === 'failed' ? outcome.hint : null,
      ]
        .filter(Boolean)
        .join(' '),
    );
  };
  return (
    <Dialog.Root open onOpenChange={(open: boolean) => (open ? undefined : onClose())}>
      <Dialog.Content width="sm" closeLabel={MCP_COPY.close}>
        <Dialog.Title>{ONE_COPY.renameTitle}</Dialog.Title>
        <form
          className="flex flex-col gap-(--cue-space-3)"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <Field name="rename">
            <FieldLabel>{ONE_COPY.renameLabel}</FieldLabel>
            <Input value={draft} autoComplete="off" onValueChange={(value: string) => setDraft(value)} />
          </Field>
          <SaidLine said={problem === null ? null : { ok: false, text: <UntrustedText text={problem} /> }} />
          <div className="flex justify-end gap-(--cue-space-2)">
            <Button variant="secondary" disabled={busy} onClick={onClose}>
              {ONE_COPY.cancel}
            </Button>
            <Button variant="primary" type="submit" loading={busy}>
              {ONE_COPY.save}
            </Button>
          </div>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
}

/** What core's undo came to, in a line for the list: each part as the entry it is again. */
function undoneLine(data: unknown): string {
  const { registered } = readUndone(data);
  return ONE_COPY.undone(
    registered
      .map((each) => `${partName(each.server)} as “${each.name}”${each.applied ? '' : ' (not registered)'}`)
      .join('; ') || 'its parts are entries of their own again',
  );
}

/**
 * The parts of a change that reach more than the connection does now: a part added, an account let go or moved, or
 * read-only off — what the person is asked to approve.
 */
function reachingMore(view: ConnectionView, parts: readonly ConnectionPartRequest[]): ConnectionPartRequest[] {
  return parts.filter((part) => {
    const now = view.parts.find((each) => each.server === part.server);
    if (now === undefined) return true;
    if (now.account !== null && (part.account ?? null) !== now.account) return true;
    return now.readOnly && part.readOnly !== true;
  });
}
