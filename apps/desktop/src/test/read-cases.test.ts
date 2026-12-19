/*
 * A case's two hand-over fields, read at the app's edge (hand-over design 2026-11-22 §6, plan X1): a real source may say
 * it came from Discover (`from: 'discover'`), and what a case should do may be proposed (`proposed: true`), on either
 * kind. Both are read and kept, a case without them reads exactly as before, and any other value is a shape the app
 * does not know. Find real examples' hits never say where they came from. Every case here is made up.
 */
import { describe, expect, it } from 'vitest';
import { readCase, readCasesList } from '../screens/workflows/test/read-cases.ts';
import { slackHits } from '../screens/workflows/test/search-hits.ts';
import { inputOf } from '../screens/workflows/test/use-cases.ts';
import type { WorkflowCaseV1 } from '../workflows/conversation-types.ts';
import { UnknownShapeError } from '../workflows/types.ts';

/** A kept case of a made-up Slack message from Mira Okafor in #support. */
function kept(fields: Partial<WorkflowCaseV1> = {}): WorkflowCaseV1 {
  return {
    id: 'c_00000000000000a1',
    ruleId: 'mira-bugs',
    name: 'Mira Okafor · The checkout button does nothing',
    message: {
      type: 'slack.message.posted',
      from: 'Mira Okafor <U0MIRA001>',
      where: '#support <C0SUPPORT>',
      subject: null,
      text: 'The checkout button does nothing on Safari',
      attachments: ['safari.png'],
      account: 'acc_slack_acme',
    },
    answers: {},
    realJudges: false,
    expect: { kind: 'ends-at', step: 'reply', through: ['judge', 'issue'] },
    source: {
      kind: 'real',
      channel: 'slack',
      account: 'acc_slack_acme',
      sourceId: 'C0SUPPORT/1792486000.000100',
      at: '2026-10-20T10:12:00.000Z',
    },
    createdAt: '2026-11-22T10:00:00.000Z',
    updatedAt: '2026-11-22T10:00:00.000Z',
    last: null,
    ...fields,
  };
}

/** What the event service would send: the case as JSON. */
const wire = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

describe('a case’s hand-over fields', () => {
  it('a real source from Discover and a proposed end are read and kept, through storage and back', () => {
    const fromDiscover = kept({
      expect: { kind: 'ends-at', step: 'reply', through: ['judge', 'issue'], proposed: true },
      source: {
        kind: 'real',
        channel: 'slack',
        account: 'acc_slack_acme',
        sourceId: 'C0SUPPORT/1792486000.000100',
        at: '2026-10-20T10:12:00.000Z',
        from: 'discover',
      },
    });
    const read = readCase(wire(fromDiscover));
    expect(read).toEqual(fromDiscover);
    expect(read.expect).toMatchObject({ proposed: true });
    expect(read.source).toMatchObject({ from: 'discover' });
    // As the editor holds it to update it: both fields still there.
    expect(inputOf(read).expect).toMatchObject({ proposed: true });
    expect(inputOf(read).source).toMatchObject({ from: 'discover' });
    // In a list, as `workflow cases list` gives it.
    expect(readCasesList(wire({ ruleId: 'mira-bugs', cases: [fromDiscover] }))).toEqual([fromDiscover]);
  });

  it('a proposed case that should not start is read too: proposed is on either kind', () => {
    const proposed = kept({ expect: { kind: 'not-started', proposed: true } });
    expect(readCase(wire(proposed)).expect).toEqual({ kind: 'not-started', proposed: true });
  });

  it('a case without them reads as before: no field is added', () => {
    const old = kept();
    const read = readCase(wire(old));
    expect(read).toEqual(old);
    expect('proposed' in read.expect).toBe(false);
    expect('from' in read.source).toBe(false);
    const notStarted = readCase(wire(kept({ expect: { kind: 'not-started' } })));
    expect(notStarted.expect).toEqual({ kind: 'not-started' });
    expect('proposed' in notStarted.expect).toBe(false);
  });

  it('any other value is a shape the app does not know', () => {
    const shaped = (expect: unknown, source: unknown) => wire({ ...kept(), expect, source });
    const real = kept().source;
    const ends = { kind: 'ends-at', step: 'reply', through: [] };
    expect(() => readCase(shaped({ ...ends, proposed: false }, real))).toThrow(UnknownShapeError);
    expect(() => readCase(shaped({ ...ends, proposed: 'yes' }, real))).toThrow(UnknownShapeError);
    expect(() => readCase(shaped({ kind: 'not-started', proposed: null }, real))).toThrow(UnknownShapeError);
    expect(() => readCase(shaped(ends, { ...real, from: 'search' }))).toThrow(UnknownShapeError);
    expect(() => readCase(shaped(ends, { ...real, from: null }))).toThrow(UnknownShapeError);
  });

  it('Find real examples’ hits never say where they came from', () => {
    const [hit] = slackHits(
      {
        hits: [
          {
            channelId: 'C0SUPPORT',
            channelName: 'support',
            author: { displayName: { text: 'Mira Okafor' } },
            message: { ts: '1792486000.000100', enveloped: 'The checkout button does nothing' },
          },
        ],
      },
      'acc_slack_acme',
      'slack.message.posted',
    );
    expect(hit?.source.kind).toBe('real');
    expect(hit !== undefined && 'from' in hit.source).toBe(false);
  });
});
