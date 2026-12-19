/*
 * Discover's messages kept as test cases (hand-over design 2026-11-22 §6, plan X3): once the draft's trigger reads, each
 * of the finding's messages of the trigger's channel is read again in full, fresh, and kept as a case with where it came
 * from, what it should do proposed from what the person did — never "doesn't start" — and a flag, not a case, where the
 * draft can't say. Against a fake event service and fake Slack and Gmail reads; every person, message and id is made up,
 * nothing runs, and nothing reaches Slack or Gmail.
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import { type ReactNode, useState } from 'react';
import { describe, expect, it } from 'vitest';
import { BridgeProvider } from '../bridge-context.tsx';
import { AppDataProvider } from '../data.tsx';
import type { Call, KeptFindingRowV1, KeptFindingV1 } from '../ipc.ts';
import { textBookOf } from '../messages/text.ts';
import type { JsonObject } from '../rule-editor/model.ts';
import { TenantProvider } from '../screens/tenant/TenantProvider.tsx';
import {
  caseOfExample,
  type DiscoverKeep,
  proposeFor,
  useDiscoverExamples,
  useFindingMade,
  useMadeFinding,
} from '../screens/workflows/test/discover-examples.ts';
import { slackWords } from '../screens/workflows/test/search-hits.ts';
import { useCases } from '../screens/workflows/test/use-cases.ts';
import type { WorkflowCaseInputV1 } from '../workflows/conversation-types.ts';
import type { DiscoverSeedV1 } from '../workflows/discover-writeup-types.ts';
import { type CasesService, ran, step, written } from './cases-bridge.ts';
import {
  BUGS,
  bugsService,
  EMPTY,
  MAIL,
  mailExample,
  SENTINEL,
  seedOf,
  slackExample,
  slackRow,
  ts,
  WORDS,
} from './discover-cases.ts';
import { EXAMPLE_INSTALLATION, failed } from './fake-bridge.ts';

/** The editor's two hooks, as WorkflowEditor holds them: the cases, and the keeping after them. */
function keeping(
  service: CasesService,
  seed: DiscoverSeedV1 | null,
  document: JsonObject,
  saved: { ruleId: string; saved: boolean } = { ruleId: 'mira-bugs', saved: false },
) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <BridgeProvider bridge={service.bridge}>{children}</BridgeProvider>
  );
  return renderHook(
    ({ draft }: { draft: JsonObject }) => {
      const cases = useCases(saved);
      const kept = useDiscoverExamples({ seed, document: draft, cases });
      return { cases, kept };
    },
    { wrapper, initialProps: { draft: document } },
  );
}

type Hooked = ReturnType<typeof keeping>;

/** Once keeping is done: what it came to. */
async function kept(hooked: Hooked): Promise<Extract<DiscoverKeep, { kind: 'kept' }>> {
  return waitFor(() => {
    const { state } = hooked.result.current.kept;
    if (state.kind !== 'kept') throw new Error(`still ${state.kind}`);
    return state;
  });
}

const inputs = (hooked: Hooked) => hooked.result.current.cases.rows.map((row) => row.input);
const bySource = (hooked: Hooked, sourceId: string) =>
  inputs(hooked).find((input) => input.source.kind === 'real' && input.source.sourceId === sourceId);
const reads = (service: { asked: Call[] }, kind: Call['kind']) => service.asked.filter((call) => call.kind === kind);

/** No Discover example says it doesn't start: not a case, not one flagged. */
function neverNotStarted(hooked: Hooked, state: Extract<DiscoverKeep, { kind: 'kept' }>) {
  for (const input of [...inputs(hooked), ...state.flagged.map((each) => each.input)])
    expect(input.expect.kind).toBe('ends-at');
}

describe('Discover’s messages kept as test cases', () => {
  it('each is read again, fresh — even one the window read already — and kept as the case of its full words', async () => {
    const service = bugsService();
    const book = textBookOf(service.bridge);
    const first = slackExample(1);
    book.want({ key: 'slack:acc_slack_acme:x', channel: 'slack', account: 'acme/slack', id: first.sourceId });
    await waitFor(() => expect(book.read('slack:acc_slack_acme:x')?.state).toBe('read'));
    expect(reads(service, 'slackThread')).toHaveLength(1);

    const hooked = keeping(service, seedOf([first, slackExample(2)]), BUGS);
    const state = await kept(hooked);
    expect(state.kept).toBe(2);
    // The window's read was not used: each was read again.
    expect(reads(service, 'slackThread')).toHaveLength(3);
    expect(reads(service, 'slackThread').slice(1)).toEqual([
      { kind: 'slackThread', workspace: 'acme/slack', message: first.sourceId, limit: 1 },
      { kind: 'slackThread', workspace: 'acme/slack', message: slackExample(2).sourceId, limit: 1 },
    ]);
    const input = bySource(hooked, first.sourceId);
    // Its own words, without Slack's section after them, and from Discover.
    expect(input?.message.text).toBe(WORDS[ts(1)]);
    expect(input?.source).toEqual({
      kind: 'real',
      channel: 'slack',
      account: 'acc_slack_acme',
      sourceId: first.sourceId,
      at: first.at,
      from: 'discover',
    });
    expect(input?.message.type).toBe('slack.message.posted');
    expect(input?.message.account).toBe('acc_slack_acme');
    expect(input?.answers).toEqual({});
    expect(input?.realJudges).toBe(false);
    expect(input?.name).toBe(`Mira Okafor · ${WORDS[ts(1)]}`);
  });

  it('one that can’t be read again is not kept, and Discover’s copy is never a case’s text', async () => {
    const gone = slackExample(2);
    const service = bugsService({
      refuse: (call) =>
        call.kind === 'slackThread' && call.message === gone.sourceId
          ? failed('NOT_FOUND', 'That message is gone.', null, 66)
          : null,
    });
    const hooked = keeping(service, seedOf([slackExample(1), gone, slackExample(3)]), BUGS);
    const state = await kept(hooked);
    expect(state.unread).toEqual([{ id: 'i2', why: 'gone' }]);
    expect(state.kept).toBe(2);
    expect(bySource(hooked, gone.sourceId)).toBeUndefined();
    expect(JSON.stringify(hooked.result.current.cases.rows)).not.toContain(SENTINEL);
    expect(JSON.stringify(state.flagged)).not.toContain(SENTINEL);
  });

  it('Try again reads the ones that couldn’t be read, fresh, and keeps them', async () => {
    let down = true;
    const service = bugsService({
      refuse: (call) => (down && call.kind === 'slackThread' ? failed('BUSY', 'Slack is busy.', null, 75) : null),
    });
    const hooked = keeping(service, seedOf([slackExample(1), slackExample(2)]), BUGS);
    const before = await kept(hooked);
    expect(before.unread.map((each) => each.why)).toEqual(['busy', 'busy']);
    expect(inputs(hooked)).toEqual([]);
    down = false;
    act(() => hooked.result.current.kept.retry());
    await waitFor(() => expect(inputs(hooked)).toHaveLength(2));
    const after = await kept(hooked);
    expect(after.unread).toEqual([]);
    expect(after.kept).toBe(2);
    expect(reads(service, 'slackThread')).toHaveLength(4);
  });

  it('Slack’s author and place are written by their ids, as a case’s run matches them', async () => {
    const service = bugsService();
    const dm = slackExample(2, {
      channelId: 'D0MIRA001',
      where: 'DM with Mira Okafor',
      sourceId: `D0MIRA001/${ts(2)}`,
    });
    const noIds = slackExample(1, { userId: null, channelId: null });
    const hooked = keeping(service, seedOf([slackExample(3), dm, noIds]), BUGS);
    await kept(hooked);
    expect(bySource(hooked, slackExample(3).sourceId)?.message).toMatchObject({
      from: 'Mira Okafor <U0MIRA001>',
      where: '#support <C0SUPPORT>',
      subject: null,
    });
    expect(bySource(hooked, dm.sourceId)?.message).toMatchObject({
      from: 'Mira Okafor <U0MIRA001>',
      where: '<D0MIRA001>',
    });
    expect(bySource(hooked, noIds.sourceId)?.message).toMatchObject({ from: 'Mira Okafor', where: '#support' });
  });

  it('Slack’s own sections after the words are dropped, with the function Find real examples uses', () => {
    const text = slackRow(ts(1), 'Line one\nLine two').parent.message.enveloped;
    expect(slackWords(text)).toBe('Line one\nLine two');
    const input = caseOfExample(
      slackExample(1),
      { channel: 'slack', name: 'Mira Okafor', address: null, subject: null, text, cut: false },
      'slack.message.posted',
    );
    expect(input.message.text).toBe('Line one\nLine two');
    expect(input.message.text).not.toContain('--- Attached');
    // Named by who and its first words, at most 80 characters.
    expect(input.name).toBe('Mira Okafor · Line one');
    const long = caseOfExample(
      slackExample(1),
      {
        channel: 'slack',
        name: 'Mira Okafor',
        address: null,
        subject: null,
        text: slackRow(ts(1), 'word '.repeat(40)).parent.message.enveloped,
        cut: false,
      },
      'slack.message.posted',
    );
    expect([...long.name]).toHaveLength(80);
    expect(long.name.endsWith('…')).toBe(true);
  });

  it('a Gmail one: its sender and subject as the read gives them, its words without the Subject line', async () => {
    const service = bugsService({ words: { '18c0ffee': 'The login page is blank on the iPad.\nThanks, Mira' } });
    const hooked = keeping(service, seedOf([mailExample('18c0ffee')]), MAIL);
    await kept(hooked);
    expect(reads(service, 'gmailRead')).toEqual([{ kind: 'gmailRead', inbox: 'acme/gmail', message: '18c0ffee' }]);
    expect(bySource(hooked, '18c0ffee')?.message).toEqual({
      type: 'gmail.message.received',
      from: 'Mira Okafor <mira@acme.example>',
      where: null,
      subject: 'The login page is blank',
      text: 'The login page is blank on the iPad.\nThanks, Mira',
      attachments: ['ipad.png'],
      account: 'acc_gmail_acme',
    });
  });

  it('acted on: where the draft ends it, passing the path before it, proposed', async () => {
    const service = bugsService();
    const hooked = keeping(service, seedOf([slackExample(1), slackExample(3)]), BUGS);
    const state = await kept(hooked);
    expect(bySource(hooked, slackExample(1).sourceId)?.expect).toEqual({
      kind: 'ends-at',
      step: 'reply',
      through: ['bug', 'shot', 'issue'],
      proposed: true,
    });
    expect(bySource(hooked, slackExample(3).sourceId)?.expect).toEqual({
      kind: 'ends-at',
      step: 'ask',
      through: ['bug', 'shot'],
      proposed: true,
    });
    neverNotStarted(hooked, state);
  });

  it('acted on but not started by the draft: flagged Doesn’t start, not kept', async () => {
    const service = bugsService();
    const sam = slackExample(5, { who: 'Sam Lee', userId: 'U0SAM0001' });
    const hooked = keeping(service, seedOf([slackExample(1), sam]), BUGS);
    const state = await kept(hooked);
    expect(state.kept).toBe(1);
    expect(state.flagged.map((each) => [each.example.sourceId, each.flag])).toEqual([[sam.sourceId, 'doesnt-start']]);
    expect(bySource(hooked, sam.sourceId)).toBeUndefined();
    // Filled in for Set…: its fresh words, from Discover, and nothing it would pass for.
    expect(state.flagged[0]?.input.message.text).toBe(WORDS[ts(5)]);
    expect(state.flagged[0]?.input.expect).not.toHaveProperty('proposed');
    neverNotStarted(hooked, state);
  });

  it('not acted on: the first judge on its path answered no, run again, and that end proposed', async () => {
    const service = bugsService();
    const same = slackExample(4, { acted: false, did: 'Linked WEB-197, made nothing' });
    const hooked = keeping(service, seedOf([same]), BUGS);
    const state = await kept(hooked);
    const input = bySource(hooked, same.sourceId);
    expect(input?.answers).toEqual({ bug: 'no' });
    expect(input?.expect).toEqual({ kind: 'ends-at', step: 'bug', through: [], proposed: true });
    // Run twice: as it is, then with the judge answered no.
    const asked = service.runs.flatMap((each) => each.request.cases ?? []).map((each) => each.answers);
    expect(asked).toEqual([{}, { bug: 'no' }]);
    // The model's words of what the person did are not kept.
    expect(JSON.stringify(input)).not.toContain('WEB-197');
    neverNotStarted(hooked, state);
  });

  it('not acted on, and a condition already said no on its way: where it ended, with no second run', async () => {
    const service = bugsService();
    const asked = slackExample(3, { acted: false });
    const hooked = keeping(service, seedOf([asked]), BUGS);
    await kept(hooked);
    expect(bySource(hooked, asked.sourceId)?.expect).toEqual({
      kind: 'ends-at',
      step: 'ask',
      through: ['bug', 'shot'],
      proposed: true,
    });
    expect(service.runs.flatMap((each) => each.request.cases ?? [])).toHaveLength(1);
  });

  it('not acted on, with no judge or condition to tell it apart: flagged, not kept', async () => {
    const service = bugsService({
      run: (input) => ran(input.name, [step('issue', 'notify', 'sent'), step('reply', 'notify', 'sent')]),
    });
    const hooked = keeping(service, seedOf([slackExample(1, { acted: false }), slackExample(2)]), BUGS);
    const state = await kept(hooked);
    expect(state.flagged.map((each) => each.flag)).toEqual(['nothing-tells-apart']);
    expect(state.kept).toBe(1);
    neverNotStarted(hooked, state);
  });

  it('never “doesn’t start”: a draft that starts on none of them keeps none', async () => {
    const service = bugsService({ run: (input) => ran(input.name, [], { passed: false }) });
    const hooked = keeping(
      service,
      seedOf([slackExample(1), slackExample(2, { acted: null }), slackExample(3, { acted: false })]),
      BUGS,
    );
    const state = await kept(hooked);
    expect(state.kept).toBe(0);
    expect(state.flagged.map((each) => each.flag)).toEqual(['doesnt-start', 'doesnt-start', 'doesnt-start']);
    neverNotStarted(hooked, state);
  });

  it('proposeFor: a run that can’t be made, or comes back with an error, rejects, and nothing is proposed', async () => {
    const input = written('x', 'reply');
    await expect(
      proposeFor(slackExample(1), BUGS, async () => [ran('x', [], { error: 'The case can’t run.' })], input),
    ).rejects.toThrow('The case can’t run.');
    await expect(proposeFor(slackExample(1), BUGS, async () => [], input)).rejects.toThrow();
    await expect(
      proposeFor(slackExample(1), BUGS, async () => Promise.reject(new Error('down')), input),
    ).rejects.toThrow('down');
  });

  it('one whose message is a case already is skipped: read again, nothing; added twice, never', async () => {
    const service = bugsService({
      cases: [
        {
          ...written('Mira Okafor · The checkout button does nothing', 'reply'),
          ruleId: 'mira-bugs',
          source: {
            kind: 'real',
            channel: 'slack',
            account: 'acc_slack_acme',
            sourceId: slackExample(1).sourceId,
            at: slackExample(1).at,
            from: 'discover',
          },
        },
      ],
    });
    const hooked = keeping(service, seedOf([slackExample(1), slackExample(2)]), BUGS, {
      ruleId: 'mira-bugs',
      saved: true,
    });
    const state = await kept(hooked);
    expect(state.kept).toBe(1);
    expect(
      reads(service, 'slackThread').map((each) => (each as Extract<Call, { kind: 'slackThread' }>).message),
    ).toEqual([slackExample(2).sourceId]);
    expect(service.calls('eventsWorkflowCaseAdd')).toHaveLength(1);
    expect(
      inputs(hooked).filter(
        (input) => input.source.kind === 'real' && input.source.sourceId === slackExample(1).sourceId,
      ),
    ).toHaveLength(1);
  });

  it('a workflow holds 200 cases: the rest are not kept, and how many is said', async () => {
    const there = Array.from({ length: 198 }, (_each, at) => ({
      ...written(`Case ${at}`, 'reply'),
      ruleId: 'mira-bugs',
    }));
    const service = bugsService({ cases: there });
    const hooked = keeping(service, seedOf([1, 2, 3, 4, 5].map((at) => slackExample(at, { acted: true }))), BUGS, {
      ruleId: 'mira-bugs',
      saved: true,
    });
    const state = await kept(hooked);
    expect(state.over).toBe(3);
    expect(hooked.result.current.cases.rows).toHaveLength(200);
    expect(reads(service, 'slackThread')).toHaveLength(2);
  });

  it('they wait until the draft’s trigger reads: the empty workflow is not a draft', async () => {
    const service = bugsService();
    const hooked = keeping(service, seedOf([slackExample(1)]), EMPTY);
    await waitFor(() => expect(hooked.result.current.kept.state).toEqual({ kind: 'waiting' }));
    expect(reads(service, 'slackThread')).toEqual([]);
    hooked.rerender({ draft: BUGS });
    const state = await kept(hooked);
    expect(state.kept).toBe(1);
  });

  it('a run that can’t be made keeps nothing and waits; a changed draft tries again', async () => {
    let broken = true;
    const service = bugsService({
      refuse: (call) =>
        broken && call.kind === 'eventsWorkflowCasesRun' ? failed('CASE', 'The case can’t run.') : null,
    });
    const hooked = keeping(service, seedOf([slackExample(1)]), BUGS);
    await waitFor(() => expect(reads(service, 'eventsWorkflowCasesRun').length).toBeGreaterThan(0));
    await waitFor(() => expect(hooked.result.current.kept.state).toEqual({ kind: 'waiting' }));
    expect(inputs(hooked)).toEqual([]);
    broken = false;
    hooked.rerender({ draft: { ...BUGS, version: 2 } });
    const state = await kept(hooked);
    expect(state.kept).toBe(1);
  });

  it('only the trigger’s channel: a Gmail one is not read for a Slack draft', async () => {
    const service = bugsService();
    const hooked = keeping(service, seedOf([slackExample(1), mailExample('18c0ffee')]), BUGS);
    const state = await kept(hooked);
    expect(state.kept).toBe(1);
    expect(reads(service, 'gmailRead')).toEqual([]);
    expect(bySource(hooked, '18c0ffee')).toBeUndefined();
  });

  it('Describe it is offered at most 10 of them, the ones acted on, newest first', async () => {
    const service = bugsService();
    const examples = [
      ...Array.from({ length: 12 }, (_each, at) => slackExample(20 + at)),
      slackExample(40, { acted: false }),
    ];
    const hooked = keeping(service, seedOf(examples), BUGS);
    await kept(hooked);
    await waitFor(() => expect(hooked.result.current.kept.offer).toHaveLength(10));
    expect(hooked.result.current.kept.offer.map((each) => each.sourceId)).toEqual(
      Array.from({ length: 10 }, (_each, at) => slackExample(31 - at).sourceId),
    );
    expect(hooked.result.current.kept.offer[0]?.message.text).toBe('Hello');
  });

  it('runs go in batches of at most 5, however many there are', async () => {
    const service = bugsService();
    const hooked = keeping(service, seedOf(Array.from({ length: 12 }, (_each, at) => slackExample(20 + at))), BUGS);
    await kept(hooked);
    expect(service.runs.map((each) => each.request.cases?.length)).toEqual([5, 5, 2]);
    expect(service.runs.every((each) => each.ruleId === null && !each.request.keep)).toBe(true);
  });

  it('with no seed, or one with nothing in it, nothing happens', async () => {
    const service = bugsService();
    const none = keeping(service, null, BUGS);
    const empty = keeping(service, seedOf([]), BUGS);
    expect(none.result.current.kept.state).toEqual({ kind: 'none' });
    expect(empty.result.current.kept.state).toEqual({ kind: 'none' });
    await act(async () => {});
    expect(reads(service, 'slackThread')).toEqual([]);
    expect(service.runs).toEqual([]);
  });
});

describe('a kept finding made into the workflow (kept findings design 2026-11-23 §9)', () => {
  const FINDING = 'fnd_00000000000000a1';
  const MADE_ANSWERS = {
    workflowFindingMade: (call: Call) => ({
      kind: 'done',
      id: (call as Extract<Call, { kind: 'workflowFindingMade' }>).id,
      changed: true,
    }),
    workflowFindingRemove: (call: Call) => ({
      kind: 'done',
      id: (call as Extract<Call, { kind: 'workflowFindingRemove' }>).id,
      changed: true,
    }),
  };
  const kept = (examples: Parameters<typeof seedOf>[0]): DiscoverSeedV1 => ({
    ...seedOf(examples),
    findingId: FINDING,
  });

  /** The editor's hooks for a seed from a kept finding: the cases, the keeping, and the made finding. */
  function making(service: ReturnType<typeof bugsService>, seed: DiscoverSeedV1, saved = false) {
    const wrapper = ({ children }: { children: ReactNode }) => (
      <BridgeProvider bridge={service.bridge}>{children}</BridgeProvider>
    );
    return renderHook(
      () => {
        const cases = useCases({ ruleId: 'mira-bugs', saved });
        const examples = useDiscoverExamples({ seed, document: BUGS, cases });
        const finding = useFindingMade({ on: true, seed, workspace: 'acme', made: false, examples, cases });
        return { cases, kept: examples, finding };
      },
      { wrapper },
    );
  }

  it('the first save of a workflow whose seed has findingId calls workflowFindingMade once', async () => {
    const service = bugsService({ fixtures: MADE_ANSWERS });
    const hooked = making(service, kept([slackExample(1), slackExample(5)]));
    await waitFor(() => expect(hooked.result.current.kept.state.kind).toBe('kept'));
    await act(async () => {
      hooked.result.current.finding.saved('mira-bugs');
      hooked.result.current.finding.saved('mira-bugs');
    });
    await waitFor(() => expect(reads(service, 'workflowFindingMade')).toHaveLength(1));
    expect(reads(service, 'workflowFindingMade')).toEqual([
      { kind: 'workflowFindingMade', workspace: 'acme', id: FINDING, ruleId: 'mira-bugs' },
    ]);
    // A later save asks nothing more.
    await act(async () => hooked.result.current.finding.saved('mira-bugs'));
    expect(reads(service, 'workflowFindingMade')).toHaveLength(1);
  });

  it('one the event service couldn’t mark is asked again at the next save', async () => {
    let down = true;
    const service = bugsService({
      fixtures: MADE_ANSWERS,
      refuse: (call) =>
        down && call.kind === 'workflowFindingMade' ? failed('SERVICE_DOWN', 'The event service is off.') : null,
    });
    const hooked = making(service, kept([]));
    await act(async () => hooked.result.current.finding.saved('mira-bugs'));
    await waitFor(() => expect(reads(service, 'workflowFindingMade')).toHaveLength(1));
    // Not made: nothing removed.
    expect(reads(service, 'workflowFindingRemove')).toEqual([]);
    down = false;
    await act(async () => hooked.result.current.finding.saved('mira-bugs'));
    await waitFor(() => expect(reads(service, 'workflowFindingRemove')).toHaveLength(1));
    expect(reads(service, 'workflowFindingMade')).toHaveLength(2);
  });

  it('a cancelled Describe calls nothing', async () => {
    const service = bugsService({ fixtures: MADE_ANSWERS });
    const hooked = making(service, kept([slackExample(1)]));
    await waitFor(() => expect(hooked.result.current.kept.state.kind).toBe('kept'));
    hooked.unmount();
    await act(async () => {});
    expect(reads(service, 'workflowFindingMade')).toEqual([]);
    expect(reads(service, 'workflowFindingRemove')).toEqual([]);
  });

  it('when none waits it calls workflowFindingRemove: not before it is made, nor while a flagged one waits', async () => {
    const service = bugsService({ fixtures: MADE_ANSWERS });
    // Sam's isn't started by the draft: flagged, not kept, until the person sets it.
    const hooked = making(service, kept([slackExample(1), slackExample(5)]));
    const state = await waitFor(() => {
      const now = hooked.result.current.kept.state;
      if (now.kind !== 'kept') throw new Error(`still ${now.kind}`);
      return now;
    });
    expect(state.flagged).toHaveLength(1);
    await act(async () => {});
    expect(reads(service, 'workflowFindingRemove')).toEqual([]);
    await act(async () => hooked.result.current.finding.saved('mira-bugs'));
    await waitFor(() => expect(reads(service, 'workflowFindingMade')).toHaveLength(1));
    await act(async () => {});
    expect(reads(service, 'workflowFindingRemove')).toEqual([]);
    // Set…: the flagged one kept as a case, with what it should do.
    const flagged = state.flagged[0];
    await act(async () => {
      await hooked.result.current.cases.add({
        ...(flagged?.input as WorkflowCaseInputV1),
        expect: { kind: 'ends-at', step: 'ask', through: [] },
      });
    });
    await waitFor(() => expect(reads(service, 'workflowFindingRemove')).toHaveLength(1));
    expect(reads(service, 'workflowFindingRemove')).toEqual([
      { kind: 'workflowFindingRemove', workspace: 'acme', id: FINDING },
    ]);
  });

  it('opening a workflow whose made finding still exists offers the examples not yet cases', async () => {
    const ROW: KeptFindingRowV1 = {
      id: FINDING,
      title: 'Mira reports a bug in #support',
      source: 'slack',
      place: '#support',
      count: 3,
      last: slackExample(3).at,
      firstFoundAt: '2026-10-20T12:00:00.000Z',
      foundAt: '2026-10-20T12:00:00.000Z',
      mark: null,
      made: 'mira-bugs',
    };
    const OTHER: KeptFindingRowV1 = { ...ROW, id: 'fnd_00000000000000b2', made: null };
    const FOUND: KeptFindingV1 = {
      ...ROW,
      you: 'You made a Linear issue in WEB',
      words: 'When Mira reports a bug in #support, make a Linear issue in WEB.',
      steps: ['linear-issue'],
      from: [{ name: 'Mira Okafor', bot: false }],
      provider: 'claude',
      writeup: null,
      examples: [1, 2, 3].map((at) => ({
        channel: 'slack' as const,
        // The account's id, as the Discover request carried it; the seed names it from the workspace's accounts.
        account: 'acc_slack_acme',
        ref: { sourceId: slackExample(at).sourceId, userId: 'U0MIRA001', files: [] },
        place: '#support',
        author: 'Mira Okafor',
        at: slackExample(at).at,
        answered: `${SENTINEL} ${at}`,
        did: '',
      })),
    };
    // The first is a case already, kept when the workflow was first saved.
    const first = caseOfExample(
      { ...slackExample(1), account: 'acme/slack' },
      { channel: 'slack', name: 'Mira Okafor', address: null, subject: null, text: WORDS[ts(1)] ?? '', cut: false },
      'slack.message.posted',
    );
    const service = bugsService({
      cases: [{ ...first, expect: { kind: 'ends-at', step: 'reply', through: [] }, ruleId: 'mira-bugs' }],
      fixtures: {
        ...MADE_ANSWERS,
        workflowFindingsList: { kind: 'findings', findings: [OTHER, ROW] },
        workflowFindingShow: { kind: 'finding', finding: FOUND },
        tenantsList: [
          {
            word: 'acme',
            label: 'Acme Studio',
            implied: false,
            hasProfile: false,
            accounts: [{ name: 'acme/slack', id: 'acc_slack_acme', platform: 'slack' }],
            jobs: {},
          },
        ],
      },
    });
    // The workspace's accounts name each kept example's account, as in the app: without them none could be read again.
    service.bridge.installation = async () => ({ ...EXAMPLE_INSTALLATION, version: '0.37.0' });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <BridgeProvider bridge={service.bridge}>
        <AppDataProvider>
          <TenantProvider>{children}</TenantProvider>
        </AppDataProvider>
      </BridgeProvider>
    );
    const hooked = renderHook(
      () => {
        const [seed, setSeed] = useState<DiscoverSeedV1 | null>(null);
        useMadeFinding({ on: seed === null, workspace: 'acme', ruleId: 'mira-bugs', onFound: setSeed });
        const cases = useCases({ ruleId: 'mira-bugs', saved: true });
        const examples = useDiscoverExamples({ seed, document: BUGS, cases });
        useFindingMade({ on: true, seed, workspace: 'acme', made: true, examples, cases });
        return { seed, cases, kept: examples };
      },
      { wrapper },
    );
    await waitFor(() => expect(hooked.result.current.seed?.findingId).toBe(FINDING));
    expect(reads(service, 'workflowFindingShow')).toEqual([
      { kind: 'workflowFindingShow', workspace: 'acme', id: FINDING },
    ]);
    const state = await waitFor(() => {
      const now = hooked.result.current.kept.state;
      if (now.kind !== 'kept') throw new Error(`still ${now.kind}`);
      return now;
    });
    // Only the two not yet cases are read again and kept; the first is not kept twice.
    expect(state.kept).toBe(2);
    expect(
      reads(service, 'slackThread')
        .map((call) => (call as { message: string }).message)
        .sort(),
    ).toEqual([slackExample(2).sourceId, slackExample(3).sourceId].sort());
    const sources = service.kept
      .filter((each) => each.ruleId === 'mira-bugs')
      .map((each) => (each.source.kind === 'real' ? each.source.sourceId : ''))
      .sort();
    expect(sources).toEqual([1, 2, 3].map((at) => slackExample(at).sourceId).sort());
    // None waits now: the record goes.
    await waitFor(() =>
      expect(reads(service, 'workflowFindingRemove')).toEqual([
        { kind: 'workflowFindingRemove', workspace: 'acme', id: FINDING },
      ]),
    );
    expect(reads(service, 'workflowFindingMade')).toEqual([]);
  });

  it('a workflow no kept finding was made into reads nothing more', async () => {
    const service = bugsService({
      fixtures: { workflowFindingsList: { kind: 'findings', findings: [] } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <BridgeProvider bridge={service.bridge}>{children}</BridgeProvider>
    );
    let found = 0;
    renderHook(
      () =>
        useMadeFinding({
          on: true,
          workspace: 'acme',
          ruleId: 'mira-bugs',
          onFound: () => {
            found += 1;
          },
        }),
      { wrapper },
    );
    await waitFor(() => expect(reads(service, 'workflowFindingsList')).toHaveLength(1));
    await act(async () => {});
    expect(reads(service, 'workflowFindingShow')).toEqual([]);
    expect(found).toBe(0);
  });
});
