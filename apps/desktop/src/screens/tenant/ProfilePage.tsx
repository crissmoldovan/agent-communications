/**
 * A workspace's profile (design 2026-11-06-workspaces §11, WS37, boards `WorkspaceProfile`, `WorkspaceNewerFile`; a part
 * of the workspace's page since the sub-navigation design, board `Workspace`): how it stands, what it set up, a newer
 * file, and removing it. It "keeps an eye on the file" with `org check`: when the part opens, on Check now, and at most
 * hourly while it is open. Nothing applies a profile on its own, and no background job reads it: using a new file,
 * repairing and removing each go through core, approved in the app where it is attested.
 *
 * The page only ever holds a path and core's words about the file, never its contents.
 */
import { Button, Chip, Dialog, Panel, Sheet } from '@cueplusplus/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useBridge } from '../../bridge-context.tsx';
import { LoadingRows } from '../../components/Loading.tsx';
import { ScreenState } from '../../components/ScreenState.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import type { Screen } from '../../copy.ts';
import { type Loadable, useAppData } from '../../data.tsx';
import { useCall } from '../../hooks/use-call.ts';
import { errorMessage } from '../../ipc.ts';
import { askFor } from '../../navigation.tsx';
import {
  fileAndFolder,
  fingerprintOf,
  type OrgCheckV1,
  type OrgViewV1,
  readOrgCheck,
  readOrgView,
} from '../../tenants.ts';
import { type ChangeWords, useFlow } from '../accounts/change-flow.tsx';
import { useTenantView } from './TenantProvider.tsx';
import { type RowTone, TenantGroup, TenantRow } from './TenantRow.tsx';

/** How often the page reads the file again while it is open: at most hourly (§11). */
export const PROFILE_CHECK_EVERY_MS = 60 * 60 * 1000;

export const PROFILE_COPY = {
  title: 'Profile',
  checkNow: 'Check now',
  useNewer: 'Use a newer file…',
  checkAgain: 'Check again',
  standing: 'How it stands',
  /** The state chips, a few words each (screen text design T2): what each means is its hover. */
  upToDate: 'Up to date',
  upToDateSay: (at: string) => `This Mac matches the copy you approved. Checked ${at}.`,
  changed: 'File changed',
  changedSay: (file: string) => `${file} now differs from your copy. Nothing here changes until you agree.`,
  review: 'Review it…',
  drifted: 'Changed here',
  repair: 'Repair it…',
  gone: 'File gone',
  goneSay: 'The file isn’t there any more. Agent Comms keeps its own copy, so nothing stops.',
  goneNoCopy:
    'The file isn’t there any more, and this Mac has no copy of it yet. Nothing stops. Choose the file again.',
  goneNotTrusted:
    'The file isn’t there any more, and the copy on this Mac isn’t the one you approved. Nothing stops. Choose the file again.',
  cannotRead: 'Can’t be read',
  cannotReadSay:
    'It’s there, and this Mac can’t open it. Nothing here changes. Check who may read it, or choose it again.',
  choose: 'Choose file…',
  setUp: 'What it set up',
  theFile: 'The file',
  fileFrom: (file: string, folder: string) => `${file}, from ${folder}`,
  copyNote: 'Agent Comms keeps its own private copy, so checks keep working if the original is deleted.',
  fingerprint: 'Fingerprint',
  google: 'Google sign-in',
  googleSay: (name: string) => `${name}’s own Google app.`,
  slack: 'Slack apps',
  slackSay: (read: boolean, send: boolean, name: string) =>
    `${read && send ? 'One to read and one to post' : read ? 'One to read' : send ? 'One to post' : 'None'}, in the ${name} Slack.`,
  linear: 'Linear',
  linearSay: (urlKey: string) => `Suggests ${urlKey}`,
  /** The help's: where a profile's secrets are kept. */
  secretsSay: 'Its secrets are kept in this Mac’s secret store, and never shown.',
  suggestsNote: 'A Linear workspace it suggests connects nothing until you connect it.',
  newerNote: 'You see what changed first.',
  drop: 'Drag it in…',
  remove: 'Remove this profile',
  /** What removing it leaves, as its approval says it. */
  removeSay: (name: string) => `${name} stays, like a workspace made by hand.`,
  removeOpen: 'Remove…',
  removeTitle: (name: string) => `Remove the ${name} profile?`,
  removes: 'It removes',
  removesList: [
    'Its private copy of the file',
    'The Google sign-in it added here, with its secret',
    'The Slack apps it added here',
  ],
  leaves: 'It leaves',
  leavesList: (name: string) => [
    `The ${name} workspace, its projects and its workflows`,
    'Any Google sign-in you added yourself',
  ],
  first: 'First',
  disconnectFirst: (names: string) => `${names} still sign in through it. Disconnect them, then remove it.`,
  toAccounts: (name: string) => `Go to ${name}’s accounts ›`,
  removeAction: 'Remove',
  cancel: 'Cancel',
  reviewTitle: 'The file has changed',
  repairTitle: 'Something here was changed',
  yourCopy: 'Your copy',
  fileNow: 'The file now',
  different: 'What is different',
  new: 'New',
  goneLine: 'Gone',
  same: 'Same',
  keep: 'Keep what I have',
  useNew: 'Use the new file',
  repairWhat: 'What Repair does',
  repairWords: 'It puts these back as the profile says, and leaves everything else as it is.',
  leave: 'Leave it as it is',
  repairAction: 'Repair it',
  close: 'Close',
  unreadable: 'This profile could not be read.',
  usedNew: 'The new file is in use.',
  repaired: 'Repaired.',
  removed: 'The profile is removed.',
} as const;

/** A profile's standing, in a chip's words: the part's own. */
export function profileChipOf(check: OrgCheckV1 | null): { words: string; tone: RowTone } {
  if (check === null) return { words: PROFILE_COPY.title, tone: 'neutral' };
  if (check.drift.length > 0) return { words: PROFILE_COPY.drifted, tone: 'danger' };
  if (check.state === 'file-changed') return { words: PROFILE_COPY.changed, tone: 'warn' };
  if (check.state === 'file-gone') return { words: PROFILE_COPY.gone, tone: 'neutral' };
  if (check.state === 'cannot-read') return { words: PROFILE_COPY.cannotRead, tone: 'warn' };
  return { words: PROFILE_COPY.upToDate, tone: 'ok' };
}

/** Each line of what differs, marked: new in the file, gone from it, or the same. */
export function differences(check: OrgCheckV1): { line: string; mark: 'new' | 'gone' | 'same' }[] {
  const before = new Set(check.before);
  const after = new Set(check.after);
  return [
    ...check.after.filter((line) => !before.has(line)).map((line) => ({ line, mark: 'new' as const })),
    ...check.before.filter((line) => !after.has(line)).map((line) => ({ line, mark: 'gone' as const })),
    ...check.after.filter((line) => before.has(line)).map((line) => ({ line, mark: 'same' as const })),
  ];
}

type Sheeted = 'review' | 'repair' | null;

/** A read the part may be given by the page it is on, so the page's rail says what the part says. */
interface Reading {
  result: Loadable<unknown>;
  reload(): Promise<void>;
}

export function ProfilePart({
  word,
  onScreen,
  checked: given,
  shown: givenShow,
}: {
  word: string;
  onScreen: (screen: Screen) => void;
  /** The page's own `org check` of this profile, read again as the part opens; without one, the part reads its own. */
  checked?: Reading | undefined;
  /** The page's own `org show`; without one, the part reads its own. */
  shown?: Reading | undefined;
}) {
  const bridge = useBridge();
  const { installation } = useAppData();
  const home = installation.state === 'ready' ? (installation.value.home ?? null) : null;
  const { reload: reloadTenants, tenants } = useTenantView();
  const ownCheck = useCall<unknown>(given === undefined ? { kind: 'orgCheck', organisation: word } : null);
  const ownShow = useCall<unknown>(givenShow === undefined ? { kind: 'orgShow', organisation: word } : null);
  const checked = given ?? ownCheck;
  const shown = givenShow ?? ownShow;
  // The page read it as it opened; the part reads it again as it opens, as the profile's page did (§11).
  const checkOnOpen = useRef(given?.reload);
  useEffect(() => {
    void checkOnOpen.current?.();
  }, []);
  const [checkedAt, setCheckedAt] = useState<Date | null>(null);
  const [sheet, setSheet] = useState<Sheeted>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const checkReload = checked.reload;
  const showReload = shown.reload;
  const check = checked.result.state === 'ready' ? readOrgCheck(checked.result.value) : null;
  const org = shown.result.state === 'ready' ? readOrgView(shown.result.value) : null;

  const reloadAll = useCallback(async () => {
    await Promise.all([checkReload(), showReload(), reloadTenants()]);
  }, [checkReload, showReload, reloadTenants]);
  const flow = useFlow(reloadAll);

  // Read again at most hourly while the page is open; closed, nothing is asked (§11).
  useEffect(() => {
    const timer = setInterval(() => void checkReload(), PROFILE_CHECK_EVERY_MS);
    return () => clearInterval(timer);
  }, [checkReload]);
  useEffect(() => {
    if (checked.result.state === 'ready') setCheckedAt(new Date());
  }, [checked.result]);

  // A newer file, chosen or dropped on the small window: core's own preview says what changed, first.
  const takeFile = (path: string) => {
    void flow.run('source', { kind: 'orgUpdate', organisation: word, source: path }, updateWords(word, path));
  };
  const latestTake = useRef(takeFile);
  latestTake.current = takeFile;
  useEffect(() => {
    const stops = [
      bridge.on('profile-file-dropped', ({ path }) => latestTake.current(path)),
      bridge.on('profile-file-refused', ({ reason }) => setProblem(reason)),
    ];
    return () => {
      for (const stop of stops) void stop.then((unlisten) => unlisten()).catch(() => undefined);
    };
  }, [bridge]);

  // A sheet has said what it had to once what it was about has gone: the file is in use, or the drift is repaired.
  useEffect(() => {
    if (check === null) return;
    if (sheet === 'review' && check.state !== 'file-changed') setSheet(null);
    if (sheet === 'repair' && check.drift.length === 0) setSheet(null);
  }, [sheet, check]);

  const chooseFile = async () => {
    setProblem(null);
    try {
      const picked = await bridge.pickProfileFile();
      if (picked !== null) takeFile(picked);
    } catch (error) {
      setProblem(errorMessage(error));
    }
  };
  const openDrop = async () => {
    setProblem(null);
    try {
      await bridge.openProfileDrop();
    } catch (error) {
      setProblem(errorMessage(error));
    }
  };

  const location = org === null ? null : fileAndFolder(org.path, home);
  const label = tenants.find((tenant) => tenant.word === word)?.label ?? org?.label ?? word;

  return (
    <TenantGroup
      title={PROFILE_COPY.title}
      action={
        <span className="flex flex-wrap items-center gap-(--cue-space-1)">
          {/* Said once (N14): where the row's own button already checks again, or chooses a file, this doesn't. */}
          {check?.state === 'up-to-date' ? null : (
            <Button size="sm" variant="ghost" onClick={() => void checkReload()}>
              {PROFILE_COPY.checkNow}
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => void openDrop()}>
            {PROFILE_COPY.drop}
          </Button>
          {check?.state === 'cannot-read' || check?.state === 'file-gone' ? null : (
            <Button size="sm" variant="secondary" onClick={() => void chooseFile()}>
              {PROFILE_COPY.useNewer}
            </Button>
          )}
        </span>
      }
    >
      {checked.result.state === 'loading' ? (
        <Panel>
          <LoadingRows rows={1} />
        </Panel>
      ) : (
        <ScreenState value={checked.result}>
          {() =>
            check === null ? (
              <p role="alert" className="text-danger">
                {PROFILE_COPY.unreadable}
              </p>
            ) : (
              <section aria-label={PROFILE_COPY.standing} className="flex flex-col">
                <Panel>
                  <Standing
                    check={check}
                    file={location?.file ?? ''}
                    at={checkedAt}
                    onReview={() => setSheet('review')}
                    onChoose={() => void chooseFile()}
                    onCheck={() => void checkReload()}
                  />
                  {check.drift.length === 0 ? null : (
                    <TenantRow
                      rowKey="drifted"
                      chip={{ words: PROFILE_COPY.drifted, tone: 'danger' }}
                      say={check.drift[0]?.detail}
                      actions={
                        <Button size="sm" variant="primary" onClick={() => setSheet('repair')}>
                          {PROFILE_COPY.repair}
                        </Button>
                      }
                    />
                  )}
                </Panel>
              </section>
            )
          }
        </ScreenState>
      )}
      {problem === null ? null : (
        <p role="alert" className="text-danger">
          <UntrustedText text={problem} />
        </p>
      )}
      {sheet === null ? flow.view : null}
      {org === null || location === null ? null : (
        <section aria-label={PROFILE_COPY.setUp} className="flex flex-col gap-(--cue-space-2)">
          <h3 className="px-(--cue-space-1) font-semibold text-(length:--cue-text-label) text-fg-muted">
            {PROFILE_COPY.setUp}
          </h3>
          <Panel className="flex flex-col gap-(--cue-space-3) p-(--cue-space-5)">
            <SetUpLine term={PROFILE_COPY.theFile}>
              <UntrustedText text={PROFILE_COPY.fileFrom(location.file, location.folder)} />
            </SetUpLine>
            <SetUpLine term={PROFILE_COPY.fingerprint}>
              <span className="font-mono" data-slot="fingerprint">
                {fingerprintOf(org.sha256)}
              </span>
            </SetUpLine>
            {org.gmail === null ? null : (
              <SetUpLine term={PROFILE_COPY.google}>
                <UntrustedText text={PROFILE_COPY.googleSay(label)} />
              </SetUpLine>
            )}
            {org.slack === null ? null : (
              <SetUpLine term={PROFILE_COPY.slack}>
                <UntrustedText
                  text={PROFILE_COPY.slackSay(org.slack.hasRead, org.slack.hasSend, org.slack.workspaceName || label)}
                />
              </SetUpLine>
            )}
            {org.suggests.map((suggestion) => (
              <SetUpLine key={suggestion.urlKey} term={PROFILE_COPY.linear}>
                <UntrustedText text={PROFILE_COPY.linearSay(suggestion.urlKey)} />
              </SetUpLine>
            ))}
          </Panel>
        </section>
      )}
      <Panel>
        <TenantRow
          rowKey="remove"
          name={PROFILE_COPY.remove}
          actions={org === null ? null : <RemoveProfile org={org} label={label} word={word} onScreen={onScreen} />}
        />
      </Panel>
      {check === null ? null : (
        <ReviewSheet
          open={sheet === 'review'}
          check={check}
          org={org}
          flowView={flow.view}
          onClose={() => setSheet(null)}
          onUse={() => void flow.run('update', { kind: 'orgUpdate', organisation: word }, updateWords(word))}
        />
      )}
      {check === null ? null : (
        <RepairSheet
          open={sheet === 'repair'}
          check={check}
          flowView={flow.view}
          onClose={() => setSheet(null)}
          onRepair={() =>
            void flow.run(
              'repair',
              { kind: 'orgUpdate', organisation: word },
              {
                ...updateWords(word),
                applied: PROFILE_COPY.repaired,
              },
            )
          }
        />
      )}
    </TenantGroup>
  );
}

/** What `org update` says either way: applied at once as a repair, or prepared and approved in the app. */
function updateWords(word: string, source?: string): ChangeWords {
  return {
    applied: PROFILE_COPY.usedNew,
    asking: {
      title: PROFILE_COPY.useNew,
      body: PROFILE_COPY.newerNote,
      approved: PROFILE_COPY.usedNew,
      approve: (approvalId) => ({
        kind: 'orgUpdate',
        organisation: word,
        ...(source === undefined ? {} : { source }),
        appApproval: approvalId,
      }),
    },
  };
}

function SetUpLine({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,4fr)] gap-(--cue-space-3)">
      <span className="text-fg-muted">{term}</span>
      <span className="min-w-0 text-fg">{children}</span>
    </div>
  );
}

/** The one state the file is in, as the board's "How it stands" says it. */
function Standing({
  check,
  file,
  at,
  onReview,
  onChoose,
  onCheck,
}: {
  check: OrgCheckV1;
  file: string;
  at: Date | null;
  onReview: () => void;
  onChoose: () => void;
  onCheck: () => void;
}) {
  switch (check.state) {
    case 'up-to-date':
      return (
        <TenantRow
          rowKey="up-to-date"
          chip={{ words: PROFILE_COPY.upToDate, tone: 'ok' }}
          say={PROFILE_COPY.upToDateSay(
            at === null ? 'just now' : `at ${at.toLocaleTimeString(undefined, { timeStyle: 'short' })}`,
          )}
          actions={
            <Button size="sm" onClick={onCheck}>
              {PROFILE_COPY.checkAgain}
            </Button>
          }
        />
      );
    case 'file-changed':
      return (
        <TenantRow
          rowKey="file-changed"
          chip={{ words: PROFILE_COPY.changed, tone: 'warn' }}
          say={PROFILE_COPY.changedSay(file)}
          actions={
            <Button size="sm" variant="primary" onClick={onReview}>
              {PROFILE_COPY.review}
            </Button>
          }
        />
      );
    case 'cannot-read':
      return (
        <TenantRow
          rowKey="cannot-read"
          chip={{ words: PROFILE_COPY.cannotRead, tone: 'warn' }}
          say={check.problem === null ? PROFILE_COPY.cannotReadSay : `${PROFILE_COPY.cannotReadSay} (${check.problem})`}
          actions={
            <Button size="sm" onClick={onChoose}>
              {PROFILE_COPY.choose}
            </Button>
          }
        />
      );
    case 'file-gone':
      return (
        <TenantRow
          rowKey="file-gone"
          chip={{ words: PROFILE_COPY.gone, tone: 'neutral' }}
          say={
            check.copy === 'trusted'
              ? PROFILE_COPY.goneSay
              : check.copy === 'none'
                ? PROFILE_COPY.goneNoCopy
                : PROFILE_COPY.goneNotTrusted
          }
          actions={
            <Button size="sm" onClick={onChoose}>
              {PROFILE_COPY.choose}
            </Button>
          }
        />
      );
  }
}

const MARKS = {
  new: { words: PROFILE_COPY.new, tone: 'accent' },
  gone: { words: PROFILE_COPY.goneLine, tone: 'warn' },
  same: { words: PROFILE_COPY.same, tone: 'neutral' },
} as const;

function ReviewSheet({
  open,
  check,
  org,
  flowView,
  onClose,
  onUse,
}: {
  open: boolean;
  check: OrgCheckV1;
  org: OrgViewV1 | null;
  flowView: React.ReactNode;
  onClose: () => void;
  onUse: () => void;
}) {
  return (
    <Sheet.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <Sheet.Content side="right" closeLabel={PROFILE_COPY.close}>
        <Sheet.Title>{PROFILE_COPY.reviewTitle}</Sheet.Title>
        <div className="flex flex-col gap-(--cue-space-2)">
          {org === null ? null : (
            <SetUpLine term={PROFILE_COPY.yourCopy}>
              <span className="font-mono">{fingerprintOf(org.sha256)}</span>
            </SetUpLine>
          )}
          {check.sha256 === null ? null : (
            <SetUpLine term={PROFILE_COPY.fileNow}>
              <span className="font-mono">{fingerprintOf(check.sha256)}</span>
            </SetUpLine>
          )}
        </div>
        <h3 className="font-semibold text-fg">{PROFILE_COPY.different}</h3>
        <ul className="flex flex-col gap-(--cue-space-2)" aria-label={PROFILE_COPY.different}>
          {differences(check).map(({ line, mark }) => (
            <li key={`${mark}:${line}`} data-difference={mark} className="flex items-start gap-(--cue-space-2)">
              <Chip tone={MARKS[mark].tone} variant="tinted">
                {MARKS[mark].words}
              </Chip>
              <span className="min-w-0 text-fg">
                <UntrustedText text={line} />
              </span>
            </li>
          ))}
        </ul>
        {flowView}
        <Sheet.Footer>
          <Button variant="ghost" onClick={onClose}>
            {PROFILE_COPY.keep}
          </Button>
          <Button variant="primary" onClick={onUse}>
            {PROFILE_COPY.useNew}
          </Button>
        </Sheet.Footer>
      </Sheet.Content>
    </Sheet.Root>
  );
}

function RepairSheet({
  open,
  check,
  flowView,
  onClose,
  onRepair,
}: {
  open: boolean;
  check: OrgCheckV1;
  flowView: React.ReactNode;
  onClose: () => void;
  onRepair: () => void;
}) {
  return (
    <Sheet.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <Sheet.Content side="right" closeLabel={PROFILE_COPY.close}>
        <Sheet.Title>{PROFILE_COPY.repairTitle}</Sheet.Title>
        <ul className="flex list-disc flex-col gap-(--cue-space-1) ps-(--cue-space-5) text-fg">
          {check.drift.map((drift) => (
            <li key={`${drift.client}:${drift.detail}`}>
              <UntrustedText text={drift.detail} />
            </li>
          ))}
        </ul>
        <h3 className="font-semibold text-fg">{PROFILE_COPY.repairWhat}</h3>
        <p className="text-fg-muted">{PROFILE_COPY.repairWords}</p>
        {flowView}
        <Sheet.Footer>
          <Button variant="ghost" onClick={onClose}>
            {PROFILE_COPY.leave}
          </Button>
          <Button variant="primary" onClick={onRepair}>
            {PROFILE_COPY.repairAction}
          </Button>
        </Sheet.Footer>
      </Sheet.Content>
    </Sheet.Root>
  );
}

/**
 * Remove: what goes and what stays, and D8's refusal in the board's words. While an account still signs in through it
 * the Remove button is off, and core would refuse it anyway. Otherwise it is prepared, and approved here.
 */
function RemoveProfile({
  org,
  label,
  word,
  onScreen,
}: {
  org: OrgViewV1;
  label: string;
  word: string;
  onScreen: (screen: Screen) => void;
}) {
  const { openSection, reload, tenants } = useTenantView();
  const [open, setOpen] = useState(false);
  const after = useCallback(async () => {
    await reload();
  }, [reload]);
  const flow = useFlow(after);
  const tenant = tenants.find((each) => each.word === word);
  const held = [...new Set([...(org.gmail?.mailboxes ?? []), ...org.accounts])];
  const stillHeld = tenant?.hasProfile === false ? [] : held;
  const words: ChangeWords = {
    applied: PROFILE_COPY.removed,
    asking: {
      title: PROFILE_COPY.removeTitle(label),
      body: PROFILE_COPY.removeSay(label),
      approved: PROFILE_COPY.removed,
      approve: (approvalId) => ({ kind: 'orgRemove', organisation: word, appApproval: approvalId }),
    },
  };
  // Removed, and the record read again: the profile has gone, so the page has nothing left to say.
  useEffect(() => {
    if (tenant?.hasProfile === false) openSection({ kind: 'main' });
  }, [tenant?.hasProfile, openSection]);
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger
        render={
          <Button size="sm" variant="ghost" className="text-danger">
            {PROFILE_COPY.removeOpen}
          </Button>
        }
      />
      <Dialog.Content width="md" showCloseButton={false}>
        <Dialog.Title>
          <UntrustedText text={PROFILE_COPY.removeTitle(label)} />
        </Dialog.Title>
        <div className="grid gap-(--cue-space-4) sm:grid-cols-2">
          <div className="flex flex-col gap-(--cue-space-1)">
            <h3 className="font-semibold text-fg">{PROFILE_COPY.removes}</h3>
            <ul className="flex list-disc flex-col gap-(--cue-space-1) ps-(--cue-space-5) text-fg-muted">
              {PROFILE_COPY.removesList.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </div>
          <div className="flex flex-col gap-(--cue-space-1)">
            <h3 className="font-semibold text-fg">{PROFILE_COPY.leaves}</h3>
            <ul className="flex list-disc flex-col gap-(--cue-space-1) ps-(--cue-space-5) text-fg-muted">
              {PROFILE_COPY.leavesList(label).map((line) => (
                <li key={line}>
                  <UntrustedText text={line} />
                </li>
              ))}
            </ul>
          </div>
        </div>
        {stillHeld.length === 0 ? null : (
          <div role="status" className="flex items-start gap-(--cue-space-2)">
            <Chip tone="warn" variant="tinted">
              {PROFILE_COPY.first}
            </Chip>
            <span className="min-w-0 text-fg">
              <UntrustedText text={PROFILE_COPY.disconnectFirst(stillHeld.join(' and '))} />
            </span>
          </div>
        )}
        {flow.view}
        <Dialog.Footer>
          {stillHeld.length === 0 ? null : (
            <Button
              variant="ghost"
              onClick={() => {
                // Its accounts are this workspace's own part (N14).
                setOpen(false);
                onScreen('workspace');
                askFor({ screen: 'workspace', part: 'accounts' });
              }}
            >
              {PROFILE_COPY.toAccounts(label)}
            </Button>
          )}
          <Dialog.Close render={<Button variant="ghost">{PROFILE_COPY.cancel}</Button>} />
          <Button
            variant="primary"
            disabled={stillHeld.length > 0}
            loading={flow.busy === 'remove'}
            onClick={() => void flow.run('remove', { kind: 'orgRemove', organisation: word }, words)}
          >
            {PROFILE_COPY.removeAction}
          </Button>
        </Dialog.Footer>
      </Dialog.Content>
    </Dialog.Root>
  );
}
