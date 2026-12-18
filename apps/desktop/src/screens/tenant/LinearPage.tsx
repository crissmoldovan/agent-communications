/**
 * Linear in each workspace (design 2026-11-06-workspaces WS5, WS25, WS26, §8; boards `LinearConnections`, `LinearRefused`):
 * none, one or several Linear connections in a workspace, each with a key of its own. One key sees one Linear workspace, and
 * one Linear workspace belongs to one workspace.
 *
 * Everything here is the person's: the CLI refuses an MCP server's process, an agent's shell and an unattested origin, and no
 * tool reaches it. A key is typed into a password field React never holds. It stays in that field, masked, from Check key to
 * Save connection, is read each time for Rust's `linear_key_call`, which gives it to the CLI on stdin, and is emptied when
 * the dialog closes. Taking a team out and disconnecting list the workflows that stop, then apply at once (§12).
 */
import { Button, Chip, Dialog, Field, FieldLabel, Input, Panel, PasswordInput, Select } from '@cueplusplus/ui';
import { Plus } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { useBridge } from '../../bridge-context.tsx';
import { DoInTerminal, refusedAsUnattested, setupsAtTerminal } from '../../components/DoInTerminal.tsx';
import { InfoPopover } from '../../components/InfoPopover.tsx';
import { type JourneyDone, JourneyShell } from '../../components/Journey.tsx';
import { JourneyChoices, JourneyQuestion, JourneyTicked, JourneyWaiting } from '../../components/JourneyParts.tsx';
import { ListIconButton } from '../../components/ListHeader.tsx';
import { LoadingRows } from '../../components/Loading.tsx';
import { NeedsNewerCli } from '../../components/NeedsNewerCli.tsx';
import type { PageHelpContent } from '../../components/PageHelp.tsx';
import { RowMenu } from '../../components/RowMenu.tsx';
import { ScreenState } from '../../components/ScreenState.tsx';
import { BANNER_COPY } from '../../components/ServiceBanner.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { useAppData, useEventsVersion } from '../../data.tsx';
import { supports } from '../../gates.ts';
import { useCall } from '../../hooks/use-call.ts';
import { useChange } from '../../hooks/use-change.ts';
import { useReadAt } from '../../hooks/use-read-at.ts';
import { useReloadOnReturn } from '../../hooks/use-reload-on-return.ts';
import { readLinear } from '../../integrations.ts';
import type { CliResult, LinearKeyCall, TerminalCommand } from '../../ipc.ts';
import { errorMessage, LINEAR_APP_ERRORS } from '../../ipc.ts';
import { LINEAR_CONNECTIONS as CONNECTIONS } from '../../screen-reads.ts';
import {
  type LinearAppCheckView,
  type LinearAppView,
  type LinearCheckV1,
  type LinearConnectionView,
  readLinearAppCheck,
  readLinearCheck,
  readLinearConnections,
  readLinearConnectStart,
  readOrgView,
  readStopping,
  type StoppingWorkflow,
  type TenantViewV1,
} from '../../tenants.ts';
import { useAccountDetails } from '../accounts/AccountDetails.tsx';
import { AccountNamesScope } from '../accounts/account-names.tsx';
import { linearFacts } from '../accounts/shown-name.ts';
import { ScreenFrame } from '../Screen.tsx';
import { LinearTeamList } from './LinearTeamList.tsx';
import { TenantChoice, TenantMark } from './Switcher.tsx';
import { joinWords, StopsSheet, TAKE_OUT_COPY } from './TakeOutSheet.tsx';
import { useTenantView } from './TenantProvider.tsx';
import { TenantGroup, TenantRow, TenantTile } from './TenantRow.tsx';

export const LINEAR_COPY = {
  title: 'Linear',
  backTo: (where: string) => `‹ ${where}`,
  allWorkspaces: 'All workspaces',
  add: 'Add a Linear connection…',
  inWorkspace: (where: string) => `In ${where}`,
  noneChip: 'Not connected',
  noneSay: 'Agents can’t add issues from this workspace.',
  connectHere: 'Connect one here…',
  connected: 'Connected',
  subOf: (organization: string) => `Linear workspace ${organization}`,
  sees: (teams: readonly string[]) =>
    teams.length === 0
      ? 'It may use no team yet.'
      : teams.length === 1
        ? `Sees the team ${teams[0]}.`
        : `Sees the teams ${joinWords(teams)}.`,
  usedBy: (count: number) => (count === 1 ? 'One workflow uses it.' : `${count} workflows use it.`),
  changeTeams: 'Change teams…',
  replaceKey: 'Replace its key…',
  disconnect: 'Disconnect from this Mac…',
  more: (name: string) => `More for ${name}`,
  suggested: 'Suggested',
  suggestedSub: (urlKey: string) => `Linear workspace ${urlKey}`,
  suggestedSay: 'The profile suggests it. It connects nothing here.',
  connect: 'Connect…',
  dialogTitle: 'Connect Linear',
  connectIn: (where: string) => `Connect Linear · ${where}`,
  pasteKey: 'Paste a Linear key',
  nameIt: 'Name it',
  next: 'Next',
  doneWhere: 'Workspace',
  doneKey: 'Key',
  doneTeams: 'Teams',
  notUsing: 'Not using Linear',
  none: 'Linear isn’t connected',
  belongs: (where: string) => `It belongs to ${where}.`,
  whichWorkspace: 'Which workspace is it in?',
  keyLabel: 'Its Linear key',
  keyPlaceholder: 'Paste your Linear key',
  check: 'Check key',
  keyHint: 'Kept in this Mac’s keychain. Once it is saved it is never shown again.',
  cantConnect: 'Can’t connect',
  refusedKey: 'Linear refused this key.',
  taken: (organization: string, where: string, into: string) =>
    `This key sees the Linear workspace ${organization}, which is already connected in the Agent Comms workspace ${where}. One Linear workspace belongs to one Agent Comms workspace, so it can’t be connected in ${into} too.`,
  takenHere: (organization: string, into: string) =>
    `This key sees the Linear workspace ${organization}, which is already connected in ${into}.`,
  anotherKey: 'Use another key',
  goTo: (where: string) => `Go to ${where} ›`,
  found: 'Found',
  sees1: (organization: string) => `This key sees the Linear workspace ${organization}.`,
  notSuggested: (organization: string, suggested: readonly string[]) =>
    `The profile suggests ${joinWords(suggested)}, and this key sees ${organization}. You can still connect it: it is yours to decide.`,
  mismatch: 'Not what the profile suggests',
  teamsTitle: 'Which teams can agents add issues to?',
  noTeams: 'This key sees no team.',
  nameLabel: 'What to call it',
  save: 'Connect',
  saved: (where: string) => `Connection saved in ${where}.`,
  cancel: 'Cancel',
  atTerminalCheck:
    'The terminal shows what the key sees, and saves nothing. To connect it, use linear add at the same terminal.',
  teamsDialog: (name: string) => `The teams ${name} may use`,
  teamsLine: 'From the ones its key sees. Taking one out stops the workflows that use it, at once.',
  teamsUnreadable: 'What its key sees could not be read.',
  saveTeams: 'Save teams',
  teamsSaved: (name: string) => `The teams of ${name} are changed.`,
  takeTeamsTitle: (name: string) => `Take these teams out of ${name}?`,
  takeTeamsWhy: 'A workflow can only use the teams its connection may use. You can tick them here again.',
  keepTeams: 'Keep them',
  takeTeamsButton: (count: number) => `Take them out, and stop ${count === 1 ? '1 workflow' : `${count} workflows`}`,
  usesConnection: 'It adds or changes issues through this connection.',
  keyDialog: (name: string) => `Replace the key of ${name}`,
  keyLine: 'A key that sees another Linear workspace is refused: a connection is one Linear workspace.',
  saveKey: 'Save key',
  keySaved: (name: string) => `The key of ${name} is replaced.`,
  disconnectTitle: (name: string) => `Disconnect ${name}?`,
  disconnectWhy: 'Its key is removed from this Mac. To use it again, connect it again.',
  disconnectAppWhy: 'Its approval is removed from this Mac. To use it again, connect it again.',
  keepConnection: 'Keep it connected',
  disconnectButton: (count: number) =>
    count === 0 ? 'Disconnect' : `Disconnect, and stop ${count === 1 ? '1 workflow' : `${count} workflows`}`,
  disconnected: (name: string) => `${name} is disconnected.`,
  unreadable: 'The Linear connections could not be read.',
  couldNotList: TAKE_OUT_COPY.couldNotList,
  // Connecting with the organisation's Linear app (design 2026-11-26-linear-app-connect D8; board `linear-app-connect`).
  approveTitle: 'Approve in Linear',
  approveAgainTitle: 'Approve again in Linear',
  approveInfo: [
    'Linear opens in your browser. You approve there, then come back here.',
    'Issues the agents make show as your agent (via Agent Comms).',
  ],
  /** What the organisation calls its app in Linear: Agent Comms. */
  appName: 'Agent Comms',
  appSub: (where: string, urlKey: string | null) =>
    urlKey === null ? `${where}’s Linear app` : `${where}’s Linear app · ${urlKey}.linear.app`,
  continueInLinear: 'Continue in Linear ↗',
  keyInstead: 'Use a key instead',
  appInstead: 'Approve in Linear instead',
  waiting: 'Waiting for your approval in the browser',
  openAgain: 'Open again ↗',
  declined: 'Not approved',
  declinedWhy: 'Linear says it was declined.',
  timedOut: 'No answer from Linear',
  timedOutWhy: 'Nothing came back in 10 minutes.',
  otherWorkspace: 'A different Linear workspace',
  otherWhy: (got: string, where: string, named: readonly string[]) =>
    `You approved ${got}. ${where}’s profile names ${joinWords(named)}.`,
  otherAgainWhy: (got: string, name: string, is: string) => `You approved ${got}. ${name} is ${is}.`,
  chooseOther: (organization: string) => `Use ${organization}`,
  tryAgain: 'Try again ↗',
  appTaken: (organization: string, where: string) => `${organization} is already connected in ${where}.`,
  approvedDone: 'Approved',
  youInLinear: 'You in Linear',
  youInfo: ['Who “assign to me” means.', 'The app makes the issues, so Linear can’t tell it; matched by your email.'],
  youPick: 'Choose who you are',
  againDialog: (name: string) => `Approve again · ${name}`,
  worksAgain: (name: string) => `Approved · ${name} works again`,
  done: 'Done',
  // Linear's rows, by how each connects (board `settings`, `settings-menu`, `needs`).
  approvedInLinear: 'approved in Linear',
  withKey: 'with a key',
  needsApproval: 'Needs approving again',
  approveInLinear: 'Approve in Linear…',
  approveAgain: 'Approve again in Linear…',
  approvedAgain: (name: string) => `${name} is approved again.`,
} as const;

export const LINEAR_HELP: PageHelpContent = {
  what: [
    'The Linear accounts a workflow’s step can add an issue through. Each connection has its own key, which sees one Linear workspace. One Linear workspace belongs to one Agent Comms workspace, and a workspace can have several connections.',
    'A key is kept in this Mac’s keychain. Once it is saved it is never shown again: you can replace it.',
  ],
  steps: [
    'Add a connection: paste a key, check what it sees, and tick the teams workflows may use.',
    'With one connection in a workspace, a workflow’s step uses it. With several, the step chooses. With none, the step offers to connect one.',
    'Change teams or disconnect from a row: what would stop is listed first, then it applies at once.',
    'Hover a connection’s state for the teams it sees and how many workflows use it.',
  ],
};

const failure = (result: Extract<CliResult, { status: 'failed' }>): string =>
  [result.message, result.hint].filter(Boolean).join(' ');

/** The person's list of Linear connections, with their teams, and when it was last read. */
export function useLinearConnections(options: { off?: boolean } = {}) {
  const { result, reload } = useCall<unknown>(options.off === true ? null : CONNECTIONS);
  useReloadOnReturn(reload);
  const connections = useMemo(() => (result.state === 'ready' ? readLinearConnections(result.value) : null), [result]);
  const readAt = useReadAt(result);
  return { connections, result, reload, readAt };
}

/**
 * Connect Linear, as a journey (screens rework design 2026-11-16, J1; board `workspace-settings.html` Linear · connect):
 * in a workspace, never which workspace; elsewhere, which first, unless there is only one. Then its key, checked for
 * what it sees; the teams agents may add issues to; and its name. Each answered step is ticked above with Change. The key
 * stays in its masked field, which React never holds, and is read again to save it: the field stays in the page, out of
 * sight, while the later steps are asked. Closing the journey empties it. Used on the workspace's Linear part, the
 * Linear page of every workspace, a workflow's step, Describe it's question, Refused and Discover.
 *
 * When the workspace's profile names a Linear app (Linear app connect design D8, board `linear-app-connect.html`), step 1
 * is Approve in Linear instead: Continue in Linear ↗ starts the event service's flow, opens Linear's page once, and waits
 * for the approval to come back; Open again ↗ is a new flow, its own page. Declined, no answer and another Linear
 * workspace are said as on the board; Use a key instead stays the other way. The teams step then asks You in Linear too,
 * and Connect stores the flow's access, with no key. Closing the sheet before then cancels the flow. `again` approves an
 * app connection again, in one step, keeping its teams, name and workflows. No token ever reaches the window.
 */
export function ConnectLinearDialog({
  tenants,
  into: firstInto,
  fixed: given = false,
  suggests,
  profiles,
  again,
  onClose,
  onConnected,
  onGoTo,
}: {
  tenants: readonly TenantViewV1[];
  /** The workspace it opens on: with `fixed`, the only one it can be. */
  into: string | null;
  fixed?: boolean;
  /** What each workspace's profile suggests, by its word: a key seeing another gets a warning, and the person decides. */
  suggests?: ReadonlyMap<string, readonly string[]> | undefined;
  /** What the workspaces' profiles say, as the caller read them (`useLinearSuggestions`); read here when left out. */
  profiles?: LinearSuggestions | undefined;
  /** Approve again: this app connection, approved again in Linear in one step (design D3, D8). */
  again?: LinearConnectionView | undefined;
  onClose: () => void;
  onConnected: (connection: { id: string; organizationId: string | null }, label: string) => void;
  /** Go to acme: where this Linear workspace is connected already. */
  onGoTo?: ((word: string) => void) | undefined;
}) {
  const bridge = useBridge();
  // A question with one answer isn't asked (N14): with one workspace, it is that one.
  const fixed = given || again !== undefined || (tenants.length === 1 && firstInto !== null);
  const [word, setWord] = useState(again?.tenant ?? firstInto);
  const [whereDone, setWhereDone] = useState(fixed);
  const field = useRef<HTMLInputElement>(null);
  const [seen, setSeen] = useState<LinearCheckV1 | null>(null);
  const [keyDone, setKeyDone] = useState(false);
  const [teams, setTeams] = useState<readonly string[]>([]);
  const [teamsDone, setTeamsDone] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // Linear refused the key at Check key (board `workflows-describe-linear` refused): said as Can't connect.
  const [refused, setRefused] = useState(false);
  const [atTerminal, setAtTerminal] = useState(setupsAtTerminal());
  const label = tenants.find((tenant) => tenant.word === word)?.label ?? word ?? '';
  const chosenTenant = tenants.find((tenant) => tenant.word === word) ?? null;
  // The profile's Linear app, read again here each time the sheet opens, for the workspace chosen: a caller's read can be
  // from before the profile named its app (owner, 2026-11-26: Settings › Linear stayed open across the profile's update
  // and offered only a key). The caller's read answers only while this one is still being read.
  const own = useLinearSuggestions(again === undefined && chosenTenant !== null ? [chosenTenant] : []);
  const profile = profiles ?? own;
  const app = word === null ? null : ((own.reading ? profile.apps.get(word) : own.apps.get(word)) ?? null);
  const suggested = word === null ? [] : ((suggests ?? profile.suggests).get(word) ?? []);
  // Until a workspace with a profile is read here, which way it connects isn't known.
  const appReading = again === undefined && chosenTenant?.hasProfile === true && own.reading && app === null;
  // Use a key instead: the key's own step, as today.
  const [keyWay, setKeyWay] = useState(false);
  // On a Mac only: elsewhere nothing attests the app, and nothing here opens Linear's page.
  const appWay = again !== undefined || (app !== null && !setupsAtTerminal() && !keyWay);
  const [phase, setPhase] = useState<AppPhase>('start');
  const [approved, setApproved] = useState<LinearAppCheckView | null>(null);
  const [me, setMe] = useState<string | null>(null);
  // The flow the event service holds for this sheet, until it is stored or cancelled; each start is a new attempt, and an
  // older one's answer is nobody's.
  const live = useRef<string | null>(null);
  const attempt = useRef(0);
  const looked = appWay ? approved : seen;
  const taken = seen !== null && seen.connectedIn !== null;
  const drop = (flowId: string) => {
    void bridge.cli({ kind: 'eventsLinearConnectCancel', flowId }).catch(() => undefined);
  };
  const cancelFlow = async () => {
    const flowId = live.current;
    live.current = null;
    if (flowId === null) return;
    try {
      await bridge.cli({ kind: 'eventsLinearConnectCancel', flowId });
    } catch {
      // It ends by itself with its ten minutes.
    }
  };
  // Leaving the sheet any way at all cancels a flow it still holds.
  useEffect(
    () => () => {
      attempt.current += 1;
      const flowId = live.current;
      live.current = null;
      if (flowId !== null) void bridge.cli({ kind: 'eventsLinearConnectCancel', flowId }).catch(() => undefined);
    },
    [bridge],
  );
  const close = () => {
    if (field.current !== null) field.current.value = '';
    attempt.current += 1;
    void cancelFlow();
    onClose();
  };
  const forget = () => {
    setSeen(null);
    setKeyDone(false);
    setTeams([]);
    setTeamsDone(false);
    setProblem(null);
    setRefused(false);
  };
  /** Back to step 1 of the app's way: the flow it held is cancelled. */
  const restart = () => {
    attempt.current += 1;
    void cancelFlow();
    setPhase('start');
    setApproved(null);
    setMe(null);
    setTeams([]);
    setTeamsDone(false);
    setProblem(null);
  };
  const ask = async (call: LinearKeyCall, key: string): Promise<CliResult | null> => {
    setBusy(true);
    setProblem(null);
    try {
      const result = await bridge.linearKeyCall(call, key);
      if (result.status === 'failed') {
        setProblem(failure(result));
        if (refusedAsUnattested(result.code)) setAtTerminal(true);
      }
      return result;
    } catch (error) {
      setProblem(errorMessage(error));
      return null;
    } finally {
      setBusy(false);
    }
  };
  const check = async () => {
    const key = field.current?.value.trim() ?? '';
    if (key === '' || word === null) return;
    const result = await ask({ kind: 'eventsLinearCheck', tenant: word }, key);
    if (result?.status === 'failed' && result.code === 'AUTH_REQUIRED') {
      setProblem(null);
      setRefused(true);
      return;
    }
    if (result?.status !== 'ok') return;
    const read = readLinearCheck(result.data);
    if (read === null) {
      setProblem(LINEAR_COPY.unreadable);
      return;
    }
    setSeen(read);
    setTeams([]);
    setName(`${read.organization.name} Linear`);
  };
  const save = async () => {
    const key = field.current?.value.trim() ?? '';
    if (key === '' || word === null || seen === null) return;
    const result = await ask({ kind: 'eventsLinearAdd', tenant: word, name: name.trim(), teamIds: [...teams] }, key);
    if (result?.status !== 'ok') return;
    // Gone from the window as soon as it is saved.
    if (field.current !== null) field.current.value = '';
    connected(result.data);
  };
  const connected = (data: unknown) => {
    const added = data as { id?: unknown; organization?: { id?: unknown } } | null;
    onConnected(
      {
        id: typeof added?.id === 'string' ? added.id : '',
        organizationId: typeof added?.organization?.id === 'string' ? added.organization.id : null,
      },
      label,
    );
  };
  /**
   * Continue in Linear ↗, Try again ↗ and Open again ↗: a new flow — any it held is cancelled first, so its port is free
   * — its page opened once, and its wait, until the approval comes back, is declined, or ends.
   */
  const begin = async () => {
    if (word === null) return;
    attempt.current += 1;
    const mine = attempt.current;
    await cancelFlow();
    setPhase('waiting');
    setProblem(null);
    setApproved(null);
    const stale = () => mine !== attempt.current;
    const stop = (words: string) => {
      setPhase('start');
      setProblem(words);
    };
    let started: ReturnType<typeof readLinearConnectStart> = null;
    try {
      const result = await bridge.cli({
        kind: 'eventsLinearConnectStart',
        tenant: word,
        ...(again === undefined ? {} : { again: again.id }),
      });
      started = result.status === 'ok' ? readLinearConnectStart(result.data) : null;
      if (stale()) {
        if (started !== null) drop(started.flowId);
        return;
      }
      if (result.status === 'failed') return stop(failure(result));
      if (started === null) return stop(LINEAR_COPY.unreadable);
    } catch (error) {
      if (!stale()) stop(errorMessage(error));
      return;
    }
    live.current = started.flowId;
    try {
      await bridge.openLink(started.url);
    } catch (error) {
      // Still waiting: Open again ↗ is the way on.
      if (!stale()) setProblem(errorMessage(error));
    }
    let waited: CliResult;
    try {
      waited = await bridge.cli({ kind: 'eventsLinearConnectWait', flowId: started.flowId });
    } catch (error) {
      if (stale()) return;
      await cancelFlow();
      return stop(errorMessage(error));
    }
    if (stale()) return;
    if (waited.status !== 'ok') {
      await cancelFlow();
      if (waited.status === 'failed' && waited.code === LINEAR_APP_ERRORS.declined) return setPhase('declined');
      if (waited.status === 'failed' && waited.code === LINEAR_APP_ERRORS.timeout) return setPhase('timeout');
      if (waited.status === 'failed' && waited.code === LINEAR_APP_ERRORS.cancelled) return setPhase('start');
      return stop(waited.status === 'failed' ? failure(waited) : LINEAR_COPY.unreadable);
    }
    const check = readLinearAppCheck(waited.data);
    if (check === null) {
      await cancelFlow();
      return stop(LINEAR_COPY.unreadable);
    }
    setApproved(check);
    if (again !== undefined) {
      try {
        const result = await bridge.cli({ kind: 'eventsLinearApprove', connection: again.id, flowId: check.flowId });
        if (stale()) return;
        if (result.status === 'ok') {
          live.current = null;
          return setPhase('ok');
        }
        await cancelFlow();
        if (result.status === 'failed' && result.code === LINEAR_APP_ERRORS.otherWorkspace) return setPhase('other');
        return stop(result.status === 'failed' ? failure(result) : LINEAR_COPY.unreadable);
      } catch (error) {
        if (stale()) return;
        await cancelFlow();
        return stop(errorMessage(error));
      }
    }
    setTeams([]);
    setTeamsDone(false);
    setMe(check.suggestedMeId);
    setName(`${check.organization.name} Linear`);
    if (check.connectedIn !== null) return setPhase('taken');
    // A Linear workspace other than the one the profile names: said once, and the person chooses.
    if (suggested.length > 0 && !suggested.includes(check.organization.urlKey)) return setPhase('other');
    setPhase('approved');
  };
  /** Connect, for the app's way: the flow's access stored, with no key, and You in Linear. */
  const saveApproved = async () => {
    if (word === null || approved === null || me === null) return;
    setBusy(true);
    setProblem(null);
    try {
      const result = await bridge.cli({
        kind: 'eventsLinearAddApproved',
        tenant: word,
        name: name.trim(),
        teamIds: [...teams],
        flowId: approved.flowId,
        meId: me,
      });
      if (result.status !== 'ok') {
        setProblem(result.status === 'failed' ? failure(result) : LINEAR_COPY.unreadable);
        return;
      }
      // Stored: the flow is spent, and nothing is left to cancel.
      live.current = null;
      connected(result.data);
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };
  const toKey = () => {
    restart();
    setKeyWay(true);
  };
  const toApp = () => {
    if (field.current !== null) field.current.value = '';
    forget();
    setKeyWay(false);
    setPhase('start');
  };

  type Step = 'where' | 'key' | 'approve' | 'teams' | 'name';
  const first: Step = appWay ? 'approve' : 'key';
  const firstDone = appWay ? phase === 'approved' && approved !== null : keyDone;
  const steps: Step[] =
    again === undefined ? [...(fixed ? [] : (['where'] as const)), first, 'teams', 'name'] : ['approve'];
  const at: Step = !whereDone ? 'where' : !firstDone || again !== undefined ? first : !teamsDone ? 'teams' : 'name';
  const index = steps.indexOf(at);
  const teamNames =
    looked === null ? [] : looked.teams.filter((team) => teams.includes(team.id)).map((team) => team.name);
  const where = (organization: { name: string; urlKey: string }) =>
    `${organization.name} · ${organization.urlKey}.linear.app`;
  const done: JourneyDone[] = [
    ...(fixed || !whereDone
      ? []
      : [
          {
            id: 'where',
            label: LINEAR_COPY.doneWhere,
            value: <UntrustedText text={label} />,
            onChange: () => {
              if (field.current !== null) field.current.value = '';
              forget();
              restart();
              setWhereDone(false);
            },
          },
        ]),
    ...(appWay || !keyDone || seen === null
      ? []
      : [
          {
            id: 'key',
            label: LINEAR_COPY.doneKey,
            value: <UntrustedText text={where(seen.organization)} />,
            onChange: () => {
              setKeyDone(false);
              setTeamsDone(false);
            },
          },
        ]),
    ...(!appWay || again !== undefined || !firstDone || approved === null
      ? []
      : [
          {
            id: 'approved',
            label: LINEAR_COPY.approvedDone,
            value: <UntrustedText text={where(approved.organization)} />,
            onChange: restart,
          },
        ]),
    ...(!teamsDone
      ? []
      : [
          {
            id: 'teams',
            label: LINEAR_COPY.doneTeams,
            value: <UntrustedText text={teamNames.join(', ')} />,
            onChange: () => setTeamsDone(false),
          },
        ]),
  ];

  const tryAgain = (
    <Button variant="primary" onClick={() => void begin()}>
      {LINEAR_COPY.tryAgain}
    </Button>
  );
  let question: ReactNode = null;
  let primary: ReactNode = null;
  if (at === 'where') {
    question = (
      <JourneyQuestion title={LINEAR_COPY.whichWorkspace}>
        <JourneyChoices
          label={LINEAR_COPY.whichWorkspace}
          value={word}
          onPick={(next) => {
            setWord(next);
            forget();
            setKeyWay(false);
          }}
          choices={tenants.map((tenant) => ({ value: tenant.word, label: <TenantChoice tenant={tenant} /> }))}
        />
      </JourneyQuestion>
    );
    primary = (
      <Button variant="primary" disabled={word === null} onClick={() => setWhereDone(true)}>
        {LINEAR_COPY.next}
      </Button>
    );
  } else if (appReading && !keyWay) {
    // Which way it connects waits for the profile: its Linear app, or a key.
    question = <LoadingRows rows={2} />;
  } else if (at === 'approve') {
    const otherSaid =
      approved === null
        ? ''
        : again === undefined
          ? LINEAR_COPY.otherWhy(
              where(approved.organization),
              label,
              suggested.map((urlKey) => `${urlKey}.linear.app`),
            )
          : LINEAR_COPY.otherAgainWhy(
              where(approved.organization),
              again.name,
              again.organizationUrlKey === null ? again.organization : `${again.organizationUrlKey}.linear.app`,
            );
    const failed =
      phase === 'declined'
        ? { title: LINEAR_COPY.declined, why: LINEAR_COPY.declinedWhy }
        : phase === 'timeout'
          ? { title: LINEAR_COPY.timedOut, why: LINEAR_COPY.timedOutWhy }
          : phase === 'other'
            ? { title: LINEAR_COPY.otherWorkspace, why: otherSaid }
            : null;
    const keyLink =
      again === undefined && (phase === 'start' || phase === 'declined' || phase === 'timeout') ? (
        <QuietButton onClick={toKey}>{LINEAR_COPY.keyInstead}</QuietButton>
      ) : null;
    question = (
      <JourneyQuestion
        title={again === undefined ? LINEAR_COPY.approveTitle : LINEAR_COPY.approveAgainTitle}
        info={
          <InfoPopover
            term={again === undefined ? LINEAR_COPY.approveTitle : LINEAR_COPY.approveAgainTitle}
            sentences={LINEAR_COPY.approveInfo}
          />
        }
      >
        {phase === 'ok' && again !== undefined ? (
          <JourneyTicked>
            <UntrustedText text={LINEAR_COPY.worksAgain(again.name)} />
          </JourneyTicked>
        ) : (
          <div data-slot="linear-app" className={APP_ROW}>
            <TenantTile>L</TenantTile>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="font-medium text-fg">{LINEAR_COPY.appName}</span>
              <span className="min-w-0 truncate text-(length:--cue-text-label) text-fg-muted">
                <UntrustedText
                  text={
                    again === undefined
                      ? LINEAR_COPY.appSub(label, suggested.length === 1 ? (suggested[0] ?? null) : null)
                      : again.name
                  }
                />
              </span>
            </span>
          </div>
        )}
        {phase === 'waiting' ? (
          <JourneyWaiting title={LINEAR_COPY.waiting}>
            <span>
              <Button size="sm" variant="secondary" onClick={() => void begin()}>
                {LINEAR_COPY.openAgain}
              </Button>
            </span>
          </JourneyWaiting>
        ) : null}
        {failed === null ? null : (
          <div role="alert" data-slot="linear-app-failed" className={CANT}>
            <span className="font-medium text-warn">{failed.title}</span>
            <span className="text-fg">
              <UntrustedText text={failed.why} />
            </span>
          </div>
        )}
        {phase === 'taken' && approved !== null && approved.connectedIn !== null ? (
          <div role="alert" className="flex flex-col gap-(--cue-space-2)" data-slot="linear-taken">
            <span className="flex flex-wrap items-center gap-(--cue-space-2)">
              <Chip tone="warn" variant="tinted">
                {LINEAR_COPY.cantConnect}
              </Chip>
              <span className="min-w-0 flex-1 text-fg">
                <UntrustedText
                  text={LINEAR_COPY.appTaken(
                    approved.organization.name,
                    tenants.find((tenant) => tenant.word === approved.connectedIn)?.label ?? approved.connectedIn,
                  )}
                />
              </span>
            </span>
            {onGoTo === undefined || approved.connectedIn === word ? null : (
              <span>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    const elsewhere = approved.connectedIn;
                    close();
                    if (elsewhere !== null) onGoTo(elsewhere);
                  }}
                >
                  <UntrustedText
                    text={LINEAR_COPY.goTo(
                      tenants.find((tenant) => tenant.word === approved.connectedIn)?.label ?? approved.connectedIn,
                    )}
                  />
                </Button>
              </span>
            )}
          </div>
        ) : null}
        {keyLink}
      </JourneyQuestion>
    );
    primary =
      phase === 'start' ? (
        <Button variant="primary" disabled={word === null} onClick={() => void begin()}>
          {LINEAR_COPY.continueInLinear}
        </Button>
      ) : phase === 'ok' && again !== undefined ? (
        <Button
          variant="primary"
          onClick={() => onConnected({ id: again.id, organizationId: again.organizationId }, label)}
        >
          {LINEAR_COPY.done}
        </Button>
      ) : phase === 'other' && again === undefined && approved !== null ? (
        <>
          <Button variant="secondary" onClick={() => setPhase('approved')}>
            <UntrustedText text={LINEAR_COPY.chooseOther(approved.organization.name)} />
          </Button>
          {tryAgain}
        </>
      ) : phase === 'declined' || phase === 'timeout' || phase === 'other' || phase === 'taken' ? (
        tryAgain
      ) : null;
  } else if (at === 'key') {
    question = (
      <JourneyQuestion title={LINEAR_COPY.pasteKey}>
        {atTerminal && word !== null ? (
          <div className="flex flex-col gap-(--cue-space-2)">
            <p className="m-0 text-fg-muted">{LINEAR_COPY.atTerminalCheck}</p>
            <DoInTerminal
              command={{ kind: 'atTerminal', call: { kind: 'eventsLinearCheck', tenant: word } }}
              asksForKey
              onDone={close}
            />
          </div>
        ) : null}
        {refused ? (
          <div role="alert" className="flex flex-col gap-(--cue-space-2)" data-slot="linear-refused">
            <span className="flex flex-wrap items-center gap-(--cue-space-2)">
              <Chip tone="warn" variant="tinted">
                {LINEAR_COPY.cantConnect}
              </Chip>
              <span className="min-w-0 flex-1 text-fg">{LINEAR_COPY.refusedKey}</span>
            </span>
            <span className="flex flex-wrap items-center gap-(--cue-space-2)">
              <Button
                size="sm"
                onClick={() => {
                  if (field.current !== null) field.current.value = '';
                  forget();
                }}
              >
                {LINEAR_COPY.anotherKey}
              </Button>
            </span>
          </div>
        ) : null}
        {seen !== null && seen.connectedIn !== null ? (
          <div role="alert" className="flex flex-col gap-(--cue-space-2)" data-slot="linear-taken">
            <span className="flex flex-wrap items-center gap-(--cue-space-2)">
              <Chip tone="warn" variant="tinted">
                {LINEAR_COPY.cantConnect}
              </Chip>
              <span className="min-w-0 flex-1 text-fg">
                <UntrustedText
                  text={
                    seen.connectedIn === word
                      ? LINEAR_COPY.takenHere(seen.organization.name, label)
                      : LINEAR_COPY.taken(
                          seen.organization.name,
                          tenants.find((tenant) => tenant.word === seen.connectedIn)?.label ?? seen.connectedIn,
                          label,
                        )
                  }
                />
              </span>
            </span>
            <span className="flex flex-wrap items-center gap-(--cue-space-2)">
              <Button
                size="sm"
                onClick={() => {
                  if (field.current !== null) field.current.value = '';
                  forget();
                }}
              >
                {LINEAR_COPY.anotherKey}
              </Button>
              {onGoTo === undefined || seen.connectedIn === word ? null : (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    const elsewhere = seen.connectedIn;
                    close();
                    if (elsewhere !== null) onGoTo(elsewhere);
                  }}
                >
                  <UntrustedText
                    text={LINEAR_COPY.goTo(
                      tenants.find((tenant) => tenant.word === seen.connectedIn)?.label ?? seen.connectedIn,
                    )}
                  />
                </Button>
              )}
            </span>
          </div>
        ) : null}
        {seen !== null && seen.connectedIn === null ? (
          <>
            <div role="status" className="flex flex-wrap items-center gap-(--cue-space-2)">
              <Chip tone="ok" variant="tinted">
                {LINEAR_COPY.found}
              </Chip>
              <span className="min-w-0 flex-1 text-fg">
                <UntrustedText text={where(seen.organization)} />
              </span>
            </div>
            {suggested.length === 0 || suggested.includes(seen.organization.urlKey) ? null : (
              <div
                role="alert"
                data-slot="linear-not-suggested"
                className="flex flex-wrap items-center gap-(--cue-space-2)"
              >
                <Chip tone="warn" variant="tinted">
                  {LINEAR_COPY.mismatch}
                </Chip>
                <span className="min-w-0 flex-1 text-fg">
                  <UntrustedText text={LINEAR_COPY.notSuggested(seen.organization.urlKey, suggested)} />
                </span>
              </div>
            )}
          </>
        ) : null}
        {app !== null && keyWay && !setupsAtTerminal() ? (
          <QuietButton onClick={toApp}>{LINEAR_COPY.appInstead}</QuietButton>
        ) : null}
      </JourneyQuestion>
    );
    primary =
      seen !== null && !taken ? (
        <Button variant="primary" onClick={() => setKeyDone(true)}>
          {LINEAR_COPY.next}
        </Button>
      ) : atTerminal ? null : (
        <Button variant="primary" loading={busy} disabled={word === null} onClick={() => void check()}>
          {LINEAR_COPY.check}
        </Button>
      );
  } else if (at === 'teams' && looked !== null) {
    question = (
      <JourneyQuestion title={LINEAR_COPY.teamsTitle}>
        {looked.teams.length === 0 ? (
          <span className="text-fg-muted">{LINEAR_COPY.noTeams}</span>
        ) : (
          <LinearTeamList teams={looked.teams} ticked={teams} disabled={busy} onTickedChange={setTeams} />
        )}
        {appWay && approved !== null ? (
          <div data-slot="linear-you" className="flex flex-col gap-(--cue-space-2)">
            <span className="flex items-center gap-(--cue-space-2) font-medium text-fg">
              <span>{LINEAR_COPY.youInLinear}</span>
              <InfoPopover term={LINEAR_COPY.youInLinear} sentences={LINEAR_COPY.youInfo} />
            </span>
            <Select
              aria-label={LINEAR_COPY.youInLinear}
              value={me}
              placeholder={LINEAR_COPY.youPick}
              items={approved.people.map((person) => ({
                value: person.id,
                label: person.email === '' ? person.name : `${person.name} · ${person.email}`,
              }))}
              onValueChange={(value: string | null) => setMe(value)}
            />
          </div>
        ) : null}
      </JourneyQuestion>
    );
    primary = (
      <Button
        variant="primary"
        disabled={teams.length === 0 || (appWay && me === null)}
        onClick={() => setTeamsDone(true)}
      >
        {LINEAR_COPY.next}
      </Button>
    );
  } else if (at === 'name') {
    question = (
      <JourneyQuestion title={LINEAR_COPY.nameIt}>
        <Field name="linear-name">
          <FieldLabel>{LINEAR_COPY.nameLabel}</FieldLabel>
          <Input value={name} spellCheck={false} autoComplete="off" onValueChange={(value: string) => setName(value)} />
        </Field>
      </JourneyQuestion>
    );
    primary = (
      <Button
        variant="primary"
        loading={busy}
        disabled={name.trim() === '' || teams.length === 0}
        onClick={() => void (appWay ? saveApproved() : save())}
      >
        {LINEAR_COPY.save}
      </Button>
    );
  }

  return (
    <JourneyShell
      open
      onOpenChange={(next) => {
        if (!next) close();
      }}
      title={
        <UntrustedText
          text={
            again !== undefined
              ? LINEAR_COPY.againDialog(again.name)
              : fixed
                ? LINEAR_COPY.connectIn(label)
                : LINEAR_COPY.dialogTitle
          }
        />
      }
      step={index + 1}
      of={steps.length}
      steps={again === undefined}
      done={done}
      actions={
        <>
          {phase === 'ok' && again !== undefined ? null : (
            <Button variant="secondary" disabled={busy} onClick={close}>
              {LINEAR_COPY.cancel}
            </Button>
          )}
          {primary}
        </>
      }
    >
      <div className="flex flex-col gap-(--cue-space-4)">
        {question}
        {/* The key's field stays in the page, out of sight after its step: it is read again to save the connection. */}
        {(atTerminal && word !== null) || again !== undefined ? null : (
          <form
            hidden={at !== 'key' || (appReading && !keyWay) || undefined}
            className="flex flex-col gap-(--cue-space-2)"
            onSubmit={(event) => {
              event.preventDefault();
              if (seen === null) void check();
            }}
          >
            <Field name="linear-key">
              <FieldLabel>{LINEAR_COPY.keyLabel}</FieldLabel>
              <PasswordInput
                ref={field}
                showReveal={false}
                autoComplete="off"
                spellCheck={false}
                placeholder={LINEAR_COPY.keyPlaceholder}
                onChange={forget}
              />
            </Field>
            <span className="text-(length:--cue-text-ui) text-fg-muted">{LINEAR_COPY.keyHint}</span>
          </form>
        )}
        {problem === null ? null : (
          <p role="alert" className="m-0 text-danger">
            <UntrustedText text={problem} />
          </p>
        )}
      </div>
    </JourneyShell>
  );
}

/** Where step 1 of the app's way is: about to start, waiting for the browser, or what came of it. */
type AppPhase = 'start' | 'waiting' | 'declined' | 'timeout' | 'other' | 'taken' | 'approved' | 'ok';

/** The Linear app's row in step 1: one row, its own rim. */
const APP_ROW =
  'flex min-w-0 items-center gap-(--cue-space-3) rounded-surface border border-border bg-bg px-(--cue-space-4) py-(--cue-space-3)';

/** What stopped an approval, in the warning's own tint (never an edge). */
const CANT =
  'flex flex-col gap-(--cue-space-1) rounded-surface bg-(--cue-warn-soft) px-(--cue-space-4) py-(--cue-space-3)';

/** The other way, quietly: Use a key instead, Approve in Linear instead. */
function QuietButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <span>
      <Button size="sm" variant="ghost" onClick={onClick}>
        {children}
      </Button>
    </span>
  );
}

/** Replace its key…: refused by the event service if it sees another Linear workspace. */
function ReplaceKeyDialog({
  connection,
  onClose,
  onDone,
}: {
  connection: LinearConnectionView;
  onClose: () => void;
  onDone: () => void;
}) {
  const bridge = useBridge();
  const field = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [atTerminal, setAtTerminal] = useState(setupsAtTerminal());
  const save = async () => {
    const key = field.current?.value.trim() ?? '';
    if (field.current !== null) field.current.value = '';
    if (key === '') return;
    setBusy(true);
    setProblem(null);
    try {
      const result = await bridge.linearKeyCall({ kind: 'eventsLinearKey', connection: connection.id }, key);
      if (result.status === 'failed') {
        setProblem(failure(result));
        if (refusedAsUnattested(result.code)) setAtTerminal(true);
      } else onDone();
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog.Root
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <Dialog.Content width="md" showCloseButton={false}>
        <Dialog.Title>
          <UntrustedText text={LINEAR_COPY.keyDialog(connection.name)} />
        </Dialog.Title>
        <Dialog.Description>{LINEAR_COPY.keyLine}</Dialog.Description>
        {atTerminal ? (
          <DoInTerminal
            command={{ kind: 'atTerminal', call: { kind: 'eventsLinearKey', connection: connection.id } }}
            asksForKey
            onDone={onDone}
          />
        ) : (
          <form
            className="flex flex-wrap items-end gap-(--cue-space-2)"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <Field name="linear-new-key" className="min-w-64 flex-1">
              <FieldLabel>{LINEAR_COPY.keyLabel}</FieldLabel>
              <PasswordInput
                ref={field}
                showReveal={false}
                autoComplete="off"
                spellCheck={false}
                placeholder={LINEAR_COPY.keyPlaceholder}
              />
            </Field>
            <Button type="submit" variant="primary" loading={busy}>
              {LINEAR_COPY.saveKey}
            </Button>
          </form>
        )}
        {problem === null ? null : (
          <p role="alert" className="text-danger">
            <UntrustedText text={problem} />
          </p>
        )}
        <Dialog.Footer>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            {LINEAR_COPY.cancel}
          </Button>
        </Dialog.Footer>
      </Dialog.Content>
    </Dialog.Root>
  );
}

const lineOf = (flows: readonly StoppingWorkflow[]) =>
  flows.map((flow) => ({ name: flow.ruleId, line: LINEAR_COPY.usesConnection }));

/**
 * Change teams…: the teams its key sees, ticked as they stand. Adding one applies at once. Taking one out lists what stops
 * first, as disconnecting does.
 */
function ChangeTeamsDialog({
  connection,
  onClose,
  onDone,
}: {
  connection: LinearConnectionView;
  onClose: () => void;
  onDone: () => void;
}) {
  const bridge = useBridge();
  const { run } = useChange();
  const seenRead = useCall<unknown>({ kind: 'integrationShow', integration: 'linear', connection: connection.id });
  const seen = seenRead.result.state === 'ready' ? readLinear(seenRead.result.value) : null;
  const [ticked, setTicked] = useState<readonly string[]>(() => (connection.teams ?? []).map((team) => team.id));
  const [stopping, setStopping] = useState<readonly StoppingWorkflow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [terminal, setTerminal] = useState<TerminalCommand | null>(null);
  // A team it may use that its key no longer sees is still listed: it is the person's to take out.
  const offered = [
    ...(seen?.teams ?? []),
    ...(connection.teams ?? []).filter((team) => !(seen?.teams ?? []).some((each) => each.id === team.id)),
  ];
  const apply = async () => {
    const call = { kind: 'eventsLinearTeams' as const, connection: connection.id, teamIds: [...ticked] };
    if (setupsAtTerminal()) {
      setStopping(null);
      setTerminal({ kind: 'atTerminal', call });
      return;
    }
    setBusy(true);
    setProblem(null);
    const outcome = await run(call);
    setBusy(false);
    if (outcome.state === 'failed') {
      setProblem([outcome.message, outcome.hint].filter(Boolean).join(' '));
      if (refusedAsUnattested(outcome.code)) {
        setStopping(null);
        setTerminal({ kind: 'atTerminal', call });
      }
      return;
    }
    onDone();
  };
  /** What taking these out would stop, first: with nothing to stop, or nothing taken out, it applies at once. */
  const save = async () => {
    const out = (connection.teams ?? []).map((team) => team.id).filter((id) => !ticked.includes(id));
    if (out.length === 0) {
      await apply();
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      const result = await bridge.cli({ kind: 'eventsLinearUses', connection: connection.id, teamIds: out });
      const flows = result.status === 'ok' ? readStopping(result.data) : null;
      if (flows === null) {
        setProblem(result.status === 'failed' ? failure(result) : LINEAR_COPY.couldNotList);
        return;
      }
      if (flows.length === 0) {
        setBusy(false);
        await apply();
      } else setStopping(flows);
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };
  if (stopping !== null)
    return (
      <StopsSheet
        title={LINEAR_COPY.takeTeamsTitle(connection.name)}
        flows={lineOf(stopping)}
        why={LINEAR_COPY.takeTeamsWhy}
        keep={LINEAR_COPY.keepTeams}
        confirm={LINEAR_COPY.takeTeamsButton(stopping.length)}
        busy={busy}
        problem={problem}
        onConfirm={() => void apply()}
        onClose={() => setStopping(null)}
      />
    );
  return (
    <Dialog.Root
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <Dialog.Content width="md" showCloseButton={false}>
        <Dialog.Title>
          <UntrustedText text={LINEAR_COPY.teamsDialog(connection.name)} />
        </Dialog.Title>
        <Dialog.Description>{LINEAR_COPY.teamsLine}</Dialog.Description>
        <div className="flex flex-col gap-(--cue-space-1)">
          {seenRead.result.state === 'loading' ? <LoadingRows rows={2} /> : null}
          {seenRead.result.state === 'error' ? (
            <p role="alert" className="text-danger">
              {LINEAR_COPY.teamsUnreadable}
            </p>
          ) : null}
          {offered.length === 0 ? null : (
            <LinearTeamList teams={offered} ticked={ticked} disabled={busy} onTickedChange={setTicked} />
          )}
          {problem === null ? null : (
            <p role="alert" className="text-danger">
              <UntrustedText text={problem} />
            </p>
          )}
          {terminal === null ? null : <DoInTerminal command={terminal} onDone={onDone} />}
        </div>
        <Dialog.Footer>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            {LINEAR_COPY.cancel}
          </Button>
          <Button variant="primary" loading={busy} onClick={() => void save()}>
            {LINEAR_COPY.saveTeams}
          </Button>
        </Dialog.Footer>
      </Dialog.Content>
    </Dialog.Root>
  );
}

/**
 * One connection: whose key it is (design 2026-11-10-account-names §3), what it sees, how many workflows use it, and what
 * to change. Its name opens its details. How it connects is its subtitle's last fact, approved in Linear or with a key
 * (Linear app connect D8, board `settings`): an app connection is approved again where a key one's key is replaced, and
 * one whose renewal Linear refused says Needs approving again, with Approve in Linear… in place (board `needs`).
 */
export function ConnectionRow({
  connection,
  reload,
  say,
  footer,
  checkedAt = null,
}: {
  connection: LinearConnectionView;
  reload: () => Promise<void>;
  say: (words: string) => void;
  footer?: ReactNode;
  /** When the connections were last read: its details say when it was checked. */
  checkedAt?: Date | null;
}) {
  const details = useAccountDetails({ facts: linearFacts(connection), tile: 'L', agentName: connection.id, checkedAt });
  const bridge = useBridge();
  const { run } = useChange();
  const uses = useCall<unknown>({ kind: 'eventsLinearUses', connection: connection.id });
  const flows = uses.result.state === 'ready' ? readStopping(uses.result.value) : null;
  const [open, setOpen] = useState<'teams' | 'key' | 'again' | null>(null);
  const { tenants } = useTenantView();
  const byApp = connection.auth === 'app';
  const needsApproval = byApp && connection.authState === 'needs-approval';
  const [leaving, setLeaving] = useState<readonly StoppingWorkflow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [terminal, setTerminal] = useState<TerminalCommand | null>(null);
  const teams = (connection.teams ?? []).map((team) => team.name);
  const askToLeave = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const result = await bridge.cli({ kind: 'eventsLinearUses', connection: connection.id });
      const read = result.status === 'ok' ? readStopping(result.data) : null;
      if (read === null) setProblem(result.status === 'failed' ? failure(result) : LINEAR_COPY.couldNotList);
      else setLeaving(read);
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };
  const leave = async () => {
    const call = { kind: 'eventsLinearRemove', connection: connection.id } as const;
    if (setupsAtTerminal()) {
      setLeaving(null);
      setTerminal({ kind: 'atTerminal', call });
      return;
    }
    setBusy(true);
    setProblem(null);
    const outcome = await run(call);
    setBusy(false);
    if (outcome.state === 'failed') {
      setProblem([outcome.message, outcome.hint].filter(Boolean).join(' '));
      if (refusedAsUnattested(outcome.code)) {
        setLeaving(null);
        setTerminal({ kind: 'atTerminal', call });
      }
      return;
    }
    setLeaving(null);
    say(LINEAR_COPY.disconnected(connection.name));
    await reload();
  };
  return (
    <TenantRow
      rowKey={connection.id}
      tile={<TenantTile>L</TenantTile>}
      name={details.nameButton}
      sub={[details.shown.sub, byApp ? LINEAR_COPY.approvedInLinear : LINEAR_COPY.withKey]
        .filter((part) => part !== undefined && part !== '')
        .join(' · ')}
      chip={
        needsApproval
          ? { words: LINEAR_COPY.needsApproval, tone: 'warn' }
          : { words: LINEAR_COPY.connected, tone: 'ok' }
      }
      say={`${LINEAR_COPY.sees(teams)}${flows === null || flows.length === 0 ? '' : ` ${LINEAR_COPY.usedBy(flows.length)}`}`}
      actions={
        <>
          {needsApproval ? (
            <Button size="sm" variant="primary" onClick={() => setOpen('again')}>
              {LINEAR_COPY.approveInLinear}
            </Button>
          ) : (
            <Button size="sm" variant="secondary" onClick={() => setOpen('teams')}>
              {LINEAR_COPY.changeTeams}
            </Button>
          )}
          <RowMenu
            label={LINEAR_COPY.more(connection.name)}
            items={[
              ...details.menu,
              ...(needsApproval ? [{ label: LINEAR_COPY.changeTeams, onSelect: () => setOpen('teams') }] : []),
              byApp
                ? { label: LINEAR_COPY.approveAgain, onSelect: () => setOpen('again') }
                : { label: LINEAR_COPY.replaceKey, onSelect: () => setOpen('key') },
              { label: LINEAR_COPY.disconnect, danger: true, disabled: busy, onSelect: () => void askToLeave() },
            ]}
          />
        </>
      }
      below={
        <>
          {problem === null || leaving !== null ? null : (
            <p role="alert" className="text-danger">
              <UntrustedText text={problem} />
            </p>
          )}
          {terminal === null ? null : (
            <DoInTerminal
              command={terminal}
              onCancel={() => setTerminal(null)}
              onDone={() => {
                setTerminal(null);
                void reload();
              }}
            />
          )}
          {leaving === null ? null : (
            <StopsSheet
              title={LINEAR_COPY.disconnectTitle(connection.name)}
              flows={lineOf(leaving)}
              why={byApp ? LINEAR_COPY.disconnectAppWhy : LINEAR_COPY.disconnectWhy}
              keep={LINEAR_COPY.keepConnection}
              confirm={LINEAR_COPY.disconnectButton(leaving.length)}
              busy={busy}
              problem={problem}
              onConfirm={() => void leave()}
              onClose={() => {
                setLeaving(null);
                setProblem(null);
              }}
            />
          )}
          {open === 'teams' ? (
            <ChangeTeamsDialog
              connection={connection}
              onClose={() => setOpen(null)}
              onDone={() => {
                setOpen(null);
                say(LINEAR_COPY.teamsSaved(connection.name));
                void Promise.all([reload(), uses.reload()]);
              }}
            />
          ) : null}
          {open === 'again' ? (
            <ConnectLinearDialog
              tenants={tenants}
              into={connection.tenant}
              fixed
              again={connection}
              onClose={() => setOpen(null)}
              onConnected={() => {
                setOpen(null);
                say(LINEAR_COPY.approvedAgain(connection.name));
                void reload();
              }}
            />
          ) : null}
          {open === 'key' ? (
            <ReplaceKeyDialog
              connection={connection}
              onClose={() => setOpen(null)}
              onDone={() => {
                setOpen(null);
                say(LINEAR_COPY.keySaved(connection.name));
                void reload();
              }}
            />
          ) : null}
          {details.sheet}
          {footer}
        </>
      }
    />
  );
}

/** A Linear workspace a profile suggests and nothing connects yet: a row, and nothing more, until the person connects it. */
export function SuggestionRow({ urlKey, onConnect }: { urlKey: string; onConnect: () => void }) {
  return (
    <TenantRow
      rowKey={`suggested-${urlKey}`}
      tile={<TenantTile>L</TenantTile>}
      name={LINEAR_COPY.suggestedSub(urlKey)}
      chip={{ words: LINEAR_COPY.suggested, tone: 'neutral' }}
      say={LINEAR_COPY.suggestedSay}
      actions={
        <Button size="sm" variant="secondary" onClick={onConnect}>
          {LINEAR_COPY.connect}
        </Button>
      }
    />
  );
}

/** What the workspaces' profiles suggest, by word, the Linear app each names, and whether a profile's is still read. */
export interface LinearSuggestions {
  suggests: ReadonlyMap<string, readonly string[]>;
  /** The Linear app a workspace's profile names (Linear app connect D1): Connect Linear is then one approval. */
  apps: ReadonlyMap<string, LinearAppView>;
  /** A workspace with a profile may still suggest a Linear workspace: until it answers, none is said to be missing. */
  reading: boolean;
}

/** What a workspace's profile suggests, and the Linear app it names, by its word, from `org show` for each with one. */
export function useLinearSuggestions(tenants: readonly TenantViewV1[]): LinearSuggestions {
  const bridge = useBridge();
  const [found, setFound] = useState<ReadonlyMap<string, readonly string[]>>(new Map());
  const [apps, setApps] = useState<ReadonlyMap<string, LinearAppView>>(new Map());
  const words = tenants
    .filter((tenant) => tenant.hasProfile)
    .map((tenant) => tenant.word)
    .join(',');
  // The words the suggestions in `found` were read for: until they are these, they are still being read.
  const [readFor, setReadFor] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void (async () => {
      const next = new Map<string, readonly string[]>();
      const named = new Map<string, LinearAppView>();
      for (const word of words === '' ? [] : words.split(',')) {
        try {
          const result = await bridge.cli({ kind: 'orgShow', organisation: word });
          const org = result.status === 'ok' ? readOrgView(result.data) : null;
          if (org !== null && org.suggests.length > 0)
            next.set(
              word,
              org.suggests.map((suggestion) => suggestion.urlKey),
            );
          if (org?.linearApp != null) named.set(word, org.linearApp);
        } catch {
          // Nothing suggested, as far as this can read: nothing is drawn for it.
        }
      }
      if (live) {
        setFound(next);
        setApps(named);
        setReadFor(words);
      }
    })();
    return () => {
      live = false;
    };
  }, [bridge, words]);
  return { suggests: found, apps, reading: words !== '' && readFor !== words };
}

/** The page: each workspace in view, its connections and what its profile suggests. */
export function LinearPage() {
  const { installation } = useAppData();
  const { view, tenants, current, choose, openSection } = useTenantView();
  const shown = view.kind === 'one' ? tenants.filter((tenant) => tenant.word === view.word) : tenants;
  const { result: version } = useEventsVersion();
  const supported = version.state === 'ready' && supports(version.value, 'tenants');
  const { connections, result, reload, readAt } = useLinearConnections({ off: !supported });
  const profiles = useLinearSuggestions(shown);
  const { suggests, reading } = profiles;
  // Opened from a workspace's own row, the dialog knows which, and doesn't ask again (N14).
  const [adding, setAdding] = useState<{ into: string | null; fixed: boolean } | null>(null);
  const [said, say] = useState<string | null>(null);
  const back = () => openSection({ kind: 'main' });
  const frame = (children: ReactNode) => (
    <ScreenFrame
      title={LINEAR_COPY.title}
      help={LINEAR_HELP}
      service={BANNER_COPY.consequences.linear}
      actions={
        <>
          <Button size="sm" variant="ghost" onClick={back}>
            <UntrustedText text={LINEAR_COPY.backTo(current?.label ?? LINEAR_COPY.allWorkspaces)} />
          </Button>
          {supported ? (
            // A + icon as Discover's, its name on hover (the owner, 2026-11-23: no filled button on a head).
            <ListIconButton
              label={LINEAR_COPY.add}
              icon={Plus}
              onClick={() =>
                setAdding(
                  view.kind === 'one'
                    ? { into: view.word, fixed: true }
                    : { into: tenants[0]?.word ?? null, fixed: false },
                )
              }
            />
          ) : null}
        </>
      }
    >
      <AccountNamesScope>{children}</AccountNamesScope>
    </ScreenFrame>
  );
  if (version.state === 'loading') return frame(<LoadingRows />);
  if (!supported)
    return frame(
      <NeedsNewerCli
        feature="tenants"
        installed={
          version.state === 'ready' ? version.value : installation.state === 'ready' ? installation.value.version : null
        }
      />,
    );
  return frame(
    <>
      {said === null ? null : (
        <p role="status" className="text-fg-muted">
          <UntrustedText text={said} />
        </p>
      )}
      {connections === null && result.state === 'loading' ? (
        <Panel>
          <LoadingRows rows={2} />
        </Panel>
      ) : connections === null ? (
        <Panel>
          <div className="px-(--cue-pad-row-x) py-(--cue-space-3)">
            {result.state === 'ready' ? (
              <p role="alert" className="text-danger">
                {LINEAR_COPY.unreadable}
              </p>
            ) : (
              <ScreenState value={result}>{() => null}</ScreenState>
            )}
          </div>
        </Panel>
      ) : (
        shown.map((tenant) => {
          const here = connections.filter((connection) => connection.tenant === tenant.word);
          const connected = new Set(here.map((connection) => connection.organizationUrlKey));
          const suggested = (suggests.get(tenant.word) ?? []).filter((urlKey) => !connected.has(urlKey));
          return (
            <TenantGroup
              key={tenant.word}
              title={LINEAR_COPY.inWorkspace(tenant.label)}
              mark={<TenantMark tenant={tenant} />}
            >
              <Panel>
                {here.map((connection) => (
                  <ConnectionRow
                    key={connection.id}
                    connection={connection}
                    reload={reload}
                    say={say}
                    checkedAt={readAt}
                  />
                ))}
                {suggested.map((urlKey) => (
                  <SuggestionRow
                    key={urlKey}
                    urlKey={urlKey}
                    onConnect={() => setAdding({ into: tenant.word, fixed: true })}
                  />
                ))}
                {/* A profile may suggest one: until it is read, nothing says this workspace has none. */}
                {here.length === 0 && suggested.length === 0 && tenant.hasProfile && reading ? (
                  <LoadingRows rows={1} />
                ) : here.length === 0 && suggested.length === 0 ? (
                  <TenantRow
                    rowKey={`none-${tenant.word}`}
                    tile={<TenantTile>L</TenantTile>}
                    name={LINEAR_COPY.title}
                    chip={{ words: LINEAR_COPY.noneChip, tone: 'neutral' }}
                    say={LINEAR_COPY.noneSay}
                    actions={
                      <Button size="sm" variant="primary" onClick={() => setAdding({ into: tenant.word, fixed: true })}>
                        {LINEAR_COPY.connectHere}
                      </Button>
                    }
                  />
                ) : null}
              </Panel>
            </TenantGroup>
          );
        })
      )}
      {adding === null ? null : (
        <ConnectLinearDialog
          tenants={tenants}
          into={adding.into}
          fixed={adding.fixed}
          suggests={suggests}
          profiles={profiles}
          onClose={() => setAdding(null)}
          onConnected={(_connection, where) => {
            setAdding(null);
            say(LINEAR_COPY.saved(where));
            void reload();
          }}
          onGoTo={(word) => {
            choose({ kind: 'one', word });
            openSection({ kind: 'linear' });
          }}
        />
      )}
    </>,
  );
}
