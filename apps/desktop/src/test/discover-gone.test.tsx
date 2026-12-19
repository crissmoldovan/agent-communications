/*
 * A kept Discover message deleted at its source (hand-over design 2026-11-22 §7, plan X5; board state `gone`): when the
 * Test pane opens, each From Discover case's message is read again at its source, fresh, once per app session and at
 * most three at a time. One that is gone (exit 66) or not found shows Gone from Slack, its copy still runs, and Forget it
 * removes the case; any other failure marks nothing. The panel on its own, on a fake event service and fake Slack reads;
 * every person, message and id is made up, and nothing reaches Slack.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Call, CliResult } from '../ipc.ts';
import { DISCOVER_CASES_COPY as COPY, TEST_COPY } from '../screens/workflows/test/copy.ts';
import type { WorkflowCaseInputV1 } from '../workflows/conversation-types.ts';
import { type CasesService, casesService, ran, step } from './cases-bridge.ts';
import { BUGS, slackExample, slackRow, ts, WORDS } from './discover-cases.ts';
import { failed, ok } from './fake-bridge.ts';
import { renderTestPanel } from './test-panel-harness.tsx';
import { polyfillCanvas } from './workflow-bridge.ts';

beforeAll(polyfillCanvas);

const KEPT = { kind: 'kept', kept: 0, unread: [], flagged: [], over: 0 } as const;

/** A case kept from Discover's message at `at`, confirmed to end at the reply. */
function kept(at: number): WorkflowCaseInputV1 {
  const example = slackExample(at);
  const words = WORDS[ts(at)] ?? 'Hello';
  return {
    name: `Mira Okafor · ${words}`.slice(0, 80),
    message: {
      type: 'slack.message.posted',
      from: 'Mira Okafor <U0MIRA001>',
      where: '#support <C0SUPPORT>',
      subject: null,
      text: words,
      attachments: [],
      account: 'acc_slack_acme',
    },
    answers: {},
    realJudges: false,
    expect: { kind: 'ends-at', step: 'reply', through: [] },
    source: {
      kind: 'real',
      channel: 'slack',
      account: 'acc_slack_acme',
      sourceId: example.sourceId,
      at: example.at,
      from: 'discover',
    },
  };
}

/**
 * The fake event service with `cases`, and Slack's `thread` answering each message's read: its row, or `answer`'s
 * refusal for it. Every read the app makes is in `reads`.
 */
function service(
  cases: readonly WorkflowCaseInputV1[],
  answer: (stamp: string, limit: number) => CliResult | null = () => null,
): CasesService & { reads: Extract<Call, { kind: 'slackThread' }>[] } {
  const fake = casesService(cases, { run: (input) => ran(input.name, [step('reply', 'notify', 'sent')]) });
  const reads: Extract<Call, { kind: 'slackThread' }>[] = [];
  const plain = fake.bridge.cli.bind(fake.bridge);
  fake.bridge.cli = async (call) => {
    if (call.kind !== 'slackThread') return plain(call);
    reads.push(call);
    const stamp = call.message.split('/')[1] ?? '';
    return answer(stamp, call.limit) ?? ok(slackRow(stamp, WORDS[stamp] ?? 'Hello'));
  };
  return { ...fake, reads };
}

const open = (fake: CasesService) =>
  renderTestPanel(fake.bridge, BUGS, {
    extra: () => ({ discover: { examples: { state: KEPT, retry: () => undefined, offer: [] }, seed: null } }),
  });

async function group(): Promise<HTMLElement> {
  return waitFor(() => {
    const found = document.querySelector<HTMLElement>('[data-slot="from-discover"]');
    if (found === null) throw new Error('no From Discover group');
    return found;
  });
}

/** The group's row of the case kept from the message at `at`. */
function rowAt(found: HTMLElement, fake: CasesService, at: number): HTMLElement | null {
  const id = fake.kept.find(
    (each) => each.source.kind === 'real' && each.source.sourceId === slackExample(at).sourceId,
  )?.id;
  return id === undefined ? null : found.querySelector<HTMLElement>(`[data-case="${id}"]`);
}

const mark = (row: HTMLElement | null) => row?.querySelector('[data-slot="case-mark"]')?.textContent ?? '';

describe('a kept Discover message gone at its source', () => {
  it('a message Slack says is gone shows Gone from Slack; its copy still runs; Forget it removes the case', async () => {
    const fake = service([kept(1), kept(2)], (stamp) =>
      stamp === ts(2) ? failed('NOT_FOUND', 'That message is gone.', null, 66) : null,
    );
    open(fake);
    let found = await group();
    await waitFor(() => expect(mark(rowAt(found, fake, 2))).toBe(COPY.goneFrom.slack));
    expect(mark(rowAt(found, fake, 1))).toBe('Not run');
    // Read fresh at its source, once each.
    expect(fake.reads.map((each) => [each.message, each.limit])).toEqual([
      [slackExample(1).sourceId, 1],
      [slackExample(2).sourceId, 1],
    ]);
    // After Run all, the line counts it, and it still ran.
    fireEvent.click(screen.getByRole('button', { name: TEST_COPY.runAll }));
    await waitFor(() =>
      expect(found.querySelector('[data-slot="from-discover-line"]')?.textContent).toBe(
        `${COPY.pass(2)} · ${COPY.gone(1)}`,
      ),
    );
    fireEvent.click(rowAt(found, fake, 2) as HTMLElement);
    const detail = await screen.findByRole('region', { name: COPY.detail });
    expect(detail.querySelector('[data-slot="case-gone"]')?.textContent).toBe(COPY.deleted.slack);
    expect(detail.querySelector('[data-slot="case-text"]')?.textContent).toContain(WORDS[ts(2)]);
    expect(within(detail).queryByRole('button', { name: /Open in Slack/u })).toBeNull();
    expect(within(detail).getByRole('button', { name: COPY.runIt })).toBeTruthy();
    fireEvent.click(within(detail).getByRole('button', { name: COPY.forget }));
    await waitFor(() => expect(fake.calls('eventsWorkflowCaseRemove')).toHaveLength(1));
    found = await group();
    await waitFor(() => expect(found.querySelectorAll('[data-case]')).toHaveLength(1));
  });

  it('a reply Slack can’t find, in its thread or out of it, is gone too', async () => {
    const fake = service([kept(1)], (stamp) =>
      stamp === ts(1) ? ok({ channelId: 'C0SUPPORT', replies: [], complete: true }) : null,
    );
    open(fake);
    const found = await group();
    await waitFor(() => expect(mark(rowAt(found, fake, 1))).toBe(COPY.goneFrom.slack));
    expect(fake.reads.map((each) => each.limit)).toEqual([1, 200]);
  });

  it('a read that fails another way — a sign-in, Slack busy — marks nothing', async () => {
    const fake = service([kept(1), kept(2)], (stamp) =>
      stamp === ts(1)
        ? failed('AUTH', 'Sign in to Slack again.', null, 77)
        : failed('BUSY', 'Slack is busy.', null, 75),
    );
    open(fake);
    const found = await group();
    await waitFor(() => expect(fake.reads).toHaveLength(2));
    await waitFor(() => expect(found.querySelectorAll('[data-case]')).toHaveLength(2));
    expect(mark(rowAt(found, fake, 1))).toBe('Not run');
    expect(mark(rowAt(found, fake, 2))).toBe('Not run');
  });

  it('opened again in the same app session, nothing is read again', async () => {
    const fake = service([kept(1)], () => failed('NOT_FOUND', 'That message is gone.', null, 66));
    const first = open(fake);
    let found = await group();
    await waitFor(() => expect(mark(rowAt(found, fake, 1))).toBe(COPY.goneFrom.slack));
    first.unmount();
    open(fake);
    found = await group();
    await waitFor(() => expect(mark(rowAt(found, fake, 1))).toBe(COPY.goneFrom.slack));
    expect(fake.reads).toHaveLength(1);
  });

  it('at most three are read at a time', async () => {
    const waiting: (() => void)[] = [];
    let reading = 0;
    let most = 0;
    const fake = casesService([1, 2, 3, 4, 5].map(kept));
    const plain = fake.bridge.cli.bind(fake.bridge);
    fake.bridge.cli = async (call) => {
      if (call.kind !== 'slackThread') return plain(call);
      reading += 1;
      most = Math.max(most, reading);
      await new Promise<void>((resolve) => waiting.push(resolve));
      reading -= 1;
      const stamp = call.message.split('/')[1] ?? '';
      return ok(slackRow(stamp, 'Hello'));
    };
    open(fake);
    await waitFor(() => expect(waiting).toHaveLength(3));
    expect(most).toBe(3);
    for (let at = 0; at < 5; at += 1) {
      await waitFor(() => expect(waiting.length).toBeGreaterThan(at));
      waiting[at]?.();
    }
    await waitFor(() => expect(reading).toBe(0));
    expect(waiting).toHaveLength(5);
    expect(most).toBe(3);
  });
});
