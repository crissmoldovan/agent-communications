/*
 * What Discover kept, read once (kept findings design 2026-11-23 §8–§11; the follow-up of 2026-11-23, "dedupe the app
 * readers"): one reader of `workflow findings list` and `workflow finding show` for every screen, and Workflows' list and
 * the editor beside it meeting in one read of the list. Every finding, name and message here is made up; nothing is sent
 * anywhere.
 */
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BridgeProvider } from '../bridge-context.tsx';
import { AppDataProvider } from '../data.tsx';
import type { Bridge, Call, KeptFindingRowV1 } from '../ipc.ts';
import { TenantProvider } from '../screens/tenant/TenantProvider.tsx';
import { openKept } from '../screens/workflows/conversation/use-suggestion.ts';
import { readKeptRows, readKeptShow } from '../screens/workflows/found/read-kept.ts';
import { useKeptFindings } from '../screens/workflows/found/use-kept-findings.ts';
import { useMadeFinding } from '../screens/workflows/test/discover-examples.ts';
import { createFakeBridge, EXAMPLE_INSTALLATION, type FakeBridge, ok } from './fake-bridge.ts';

afterEach(cleanup);

let boundary = 0;
const env = (text: string, field = 'finding-title') => {
  boundary += 1;
  return `<untrusted-content boundary="R${boundary}" field="${field}">\n${text}\n</untrusted-content boundary="R${boundary}">`;
};

function row(id: string, title: string, fields: Partial<KeptFindingRowV1> = {}): KeptFindingRowV1 {
  return {
    id,
    title: env(title),
    source: 'slack',
    place: env('#support', 'place'),
    count: 3,
    last: '2026-11-20T09:00:00.000Z',
    firstFoundAt: '2026-11-12T10:00:00.000Z',
    foundAt: '2026-11-12T10:00:00.000Z',
    mark: null,
    made: null,
    ...fields,
  };
}

const OPEN = row('fnd_00000000000000a1', 'A supplier invoice comes by mail', { source: 'mail', mark: 'new' });
const MADE = row('fnd_00000000000000b2', 'Mira reports a bug in #support', { made: 'mira-bugs' });
/** The list as the event service answers it: one open, one made into `mira-bugs`, and one of another shape. */
const LIST = { kind: 'findings', findings: [OPEN, MADE, { ...OPEN, id: 'not-a-finding-id' }] };

/** What was seen, as the event service writes it. */
const WRITEUP = {
  parts: {
    starts: [{ text: env('Mira posts in #support', 'writeup-line'), count: null }],
    who: [],
    often: [],
    did: [],
    different: [],
    needs: [],
    open: [],
  },
  examples: [],
  newest: null,
};

/**
 * The made finding, opened, with the parts the two readers there were read apart: a sender whose `bot` is not a
 * boolean, an example without `did`, one without its author's id, and a kept write-up of another shape.
 */
const SHOW = {
  kind: 'finding',
  finding: {
    ...MADE,
    you: env('You made a Linear issue in WEB', 'finding-you'),
    words: env('When Mira reports a bug in #support, make a Linear issue in WEB.', 'finding-words'),
    steps: ['judge', 'linear-issue', 'not-a-step'],
    from: [{ name: env('Mira Okafor', 'author'), bot: 'no' }],
    provider: 'claude',
    writeup: { parts: 'of another shape' },
    examples: [
      {
        channel: 'slack',
        account: 'acc_slack_acme',
        ref: { sourceId: 'C0SUPPORT/1792915200.000200', userId: 'U0MIRA001', files: [] },
        place: env('#support', 'place'),
        author: env('Mira Okafor', 'author'),
        at: '2026-11-20T09:00:00.000Z',
        answered: env('The checkout button does nothing', 'answered'),
        did: env('You made WEB-214', 'kept-did'),
      },
      {
        channel: 'slack',
        account: 'acc_slack_acme',
        ref: { sourceId: 'C0SUPPORT/1792915100.000100', userId: 'U0MIRA001', files: [] },
        place: env('#support', 'place'),
        author: env('Mira Okafor', 'author'),
        at: '2026-11-19T09:00:00.000Z',
        answered: env('Prices show twice', 'answered'),
      },
      {
        channel: 'slack',
        account: 'acc_slack_acme',
        ref: { sourceId: 'C0SUPPORT/1792915000.000000', files: [] },
        place: env('#support', 'place'),
        author: null,
        at: '2026-11-18T09:00:00.000Z',
        answered: null,
        did: env('You posted the fix', 'kept-did'),
      },
    ],
  },
};

const TENANTS = [
  {
    word: 'acme',
    label: 'Acme Studio',
    implied: false,
    hasProfile: false,
    accounts: [{ name: 'acme/slack', id: 'acc_slack_acme', platform: 'slack' }],
    jobs: {},
  },
];

/** An event service with Discover workflows, holding `LIST` and `SHOW`, and writing `WRITEUP` when asked. */
function service(): FakeBridge {
  const bridge = createFakeBridge(
    {},
    {
      version: (call: Call) => (call.kind === 'version' && call.product === 'events-daemon' ? '0.37.0' : '0.33.0'),
      tenantsList: TENANTS,
      workflowFindingsList: LIST,
      workflowFindingShow: SHOW,
      workflowFindingWriteup: { kind: 'writeup', provider: 'claude', writeup: WRITEUP },
    },
  );
  bridge.installation = async () => ({ ...EXAMPLE_INSTALLATION, version: '0.37.0' });
  return bridge;
}

const callsOf = <K extends Call['kind']>(bridge: FakeBridge, kind: K): Extract<Call, { kind: K }>[] =>
  bridge.calls
    .filter((each) => each.command === 'cli' && (each.args as Call).kind === kind)
    .map((each) => each.args as Extract<Call, { kind: K }>);

const wrapperOf =
  (bridge: Bridge) =>
  ({ children }: { children: ReactNode }) => (
    <BridgeProvider bridge={bridge}>
      <AppDataProvider>
        <TenantProvider>{children}</TenantProvider>
      </AppDataProvider>
    </BridgeProvider>
  );

/** Workflows' list (`useKeptFindings`), with the editor of `mira-bugs` beside it once `editing` (`useMadeFinding`). */
function listAndEditor(bridge: FakeBridge, onFound: (seed: unknown) => void) {
  return renderHook(
    ({ editing }: { editing: boolean }) => {
      const kept = useKeptFindings();
      useMadeFinding({ on: editing, workspace: 'acme', ruleId: 'mira-bugs', onFound });
      return kept;
    },
    { wrapper: wrapperOf(bridge), initialProps: { editing: false } },
  );
}

describe('one reader of what Discover kept', () => {
  it('the list and the editor read the list’s rows alike; the page and Use what was seen read show alike', async () => {
    // The list: its rows as the one reader reads them, made ones too; the one of another shape left out.
    const rows = readKeptRows(LIST);
    expect(rows).toEqual([OPEN, MADE]);
    const bridge = service();
    const onFound = vi.fn();
    const hooked = listAndEditor(bridge, onFound);
    // Workflows' list: those rows, the made one left out, each with its workspace.
    await waitFor(() => expect(hooked.result.current.rows).not.toBeNull());
    expect(hooked.result.current.rows).toEqual([{ ...OPEN, workspace: 'acme' }]);
    // The editor: the made one, from the same rows, opened by its id.
    hooked.rerender({ editing: true });
    await waitFor(() => expect(onFound).toHaveBeenCalledTimes(1));
    expect(callsOf(bridge, 'workflowFindingShow')).toEqual([
      { kind: 'workflowFindingShow', workspace: 'acme', id: MADE.id },
    ]);

    // Show: what the found page reads (`readKeptShow`) is what Use what was seen opens, part for part.
    const shown = readKeptShow(SHOW);
    if (shown?.kind !== 'finding') throw new Error('show did not read');
    expect(shown.finding.from).toEqual([{ name: SHOW.finding.from[0]?.name, bot: false }]);
    expect(shown.finding.steps).toEqual(['judge', 'linear-issue']);
    expect(shown.finding.examples.map((each) => each.ref.sourceId)).toEqual([
      'C0SUPPORT/1792915200.000200',
      'C0SUPPORT/1792915000.000000',
    ]);
    expect(shown.finding.examples[1]?.ref.userId).toBeNull();
    // A kept write-up of another shape is left out, so it is written when the finding is opened.
    expect(shown.finding.writeup).toBeNull();
    const opened = await openKept(bridge, 'acme', MADE.id);
    expect(opened).toEqual({ kind: 'opened', finding: shown.finding, writeup: WRITEUP });
  });
});

describe('Workflows’ list and the editor beside it read the list once', () => {
  it('the editor finds its made finding in the list’s reading; a reload after a change reads anew', async () => {
    const bridge = service();
    const onFound = vi.fn();
    const hooked = listAndEditor(bridge, onFound);
    await waitFor(() => expect(hooked.result.current.rows).not.toBeNull());
    expect(callsOf(bridge, 'workflowFindingsList')).toEqual([{ kind: 'workflowFindingsList', workspace: 'acme' }]);
    // The saved workflow opens beside the list: its made finding is opened, and the list is not read again.
    hooked.rerender({ editing: true });
    await waitFor(() => expect(onFound).toHaveBeenCalledTimes(1));
    expect(callsOf(bridge, 'workflowFindingsList')).toHaveLength(1);
    expect(callsOf(bridge, 'workflowFindingShow')).toHaveLength(1);
    // Not useful, Undo or a Discover run's end: the list reads what is kept again.
    await act(() => hooked.result.current.reload());
    expect(callsOf(bridge, 'workflowFindingsList')).toHaveLength(2);
  });

  it('when the list’s reading doesn’t hold it (made since), the editor reads the list again, as before', async () => {
    const bridge = service();
    // The list read before the workflow was saved: the finding not yet made.
    let list: unknown = { kind: 'findings', findings: [OPEN, { ...MADE, made: null }] };
    const answer = bridge.cli.bind(bridge);
    bridge.cli = async (call: Call) => {
      if (call.kind !== 'workflowFindingsList') return answer(call);
      bridge.calls.push({ command: 'cli', args: call });
      return ok(list);
    };
    const onFound = vi.fn();
    const hooked = listAndEditor(bridge, onFound);
    await waitFor(() => expect(hooked.result.current.rows).toHaveLength(2));
    // The first save marked it made; the saved workflow opens again.
    list = LIST;
    hooked.rerender({ editing: true });
    await waitFor(() => expect(onFound).toHaveBeenCalledTimes(1));
    expect(callsOf(bridge, 'workflowFindingsList')).toHaveLength(2);
    expect(callsOf(bridge, 'workflowFindingShow')).toEqual([
      { kind: 'workflowFindingShow', workspace: 'acme', id: MADE.id },
    ]);
  });
});
